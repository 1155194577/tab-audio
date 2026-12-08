use crate::{
    audio::{Audio, Join, Plan},
    codec::{self, Codec, TokenTrack},
    edit::{Cut, Kind, Suggestion, Word},
    playback::{self, Transport},
    session::{Decision, Session},
};
use eframe::egui::{
    self, Align, Color32, Context, Frame, Key, Layout, Margin, Modifiers, RichText, Sense, Stroke,
    Ui, pos2, vec2,
};
use std::{
    fs::{File, OpenOptions},
    io::Write,
    sync::{Arc, Mutex, mpsc},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const BG: Color32 = Color32::from_rgb(20, 20, 29);
const SURFACE: Color32 = Color32::from_rgb(29, 29, 41);
const BORDER: Color32 = Color32::from_rgb(53, 50, 72);
const TEXT: Color32 = Color32::from_rgb(240, 239, 249);
const MUTED: Color32 = Color32::from_rgb(166, 161, 190);
const VIOLET: Color32 = Color32::from_rgb(195, 176, 255);
const MINT: Color32 = Color32::from_rgb(128, 235, 194);
const GHOST: Color32 = Color32::from_rgb(64, 51, 92);

#[derive(Debug, PartialEq, Eq)]
enum Shortcut {
    Previous,
    Accept,
    Skip,
    Undo,
    Play,
    Delete,
}

impl Shortcut {
    fn from_event(event: &egui::Event) -> Option<(Self, bool)> {
        let egui::Event::Key {
            key,
            modifiers,
            pressed: true,
            repeat,
            ..
        } = event
        else {
            return None;
        };
        let action = match key {
            Key::Tab if modifiers.matches_exact(Modifiers::SHIFT) => Self::Previous,
            Key::Tab if modifiers.is_none() => Self::Accept,
            Key::Escape if modifiers.is_none() => Self::Skip,
            Key::Z if modifiers.matches_exact(Modifiers::COMMAND) => Self::Undo,
            Key::Space if modifiers.is_none() => Self::Play,
            Key::Delete if modifiers.is_none() => Self::Delete,
            _ => return None,
        };
        Some((action, *repeat))
    }

    fn consume(events: &mut Vec<egui::Event>) -> Vec<Self> {
        let mut actions = Vec::new();
        events.retain(|event| {
            if let Some((action, repeat)) = Self::from_event(event) {
                if !repeat {
                    actions.push(action);
                }
                false
            } else {
                true
            }
        });
        actions
    }
}

pub struct Editor {
    audio: Arc<Audio>,
    words: Vec<Word>,
    suggestions: Vec<Suggestion>,
    session: Session,
    title: String,
    transport: Arc<Mutex<Transport>>,
    stream: Option<cpal::Stream>,
    status: String,
    selection: Option<(usize, usize)>,
    peaks: Vec<f32>,
    cache: Vec<Arc<Join>>,
    prepare: mpsc::Sender<Vec<Cut>>,
    prepared: mpsc::Receiver<Vec<Arc<Join>>>,
    codec: Codec,
    codec_worker: codec::Worker,
    codec_track: Option<Arc<TokenTrack>>,
    codec_revision: u64,
    codec_busy: bool,
    pending_audition: Option<Cut>,
    token_anchor: Option<f64>,
    token_selection: Option<(usize, usize)>,
    #[cfg(feature = "fish")]
    fish: Option<mpsc::Receiver<Result<(), String>>>,
}

impl Editor {
    pub fn new(
        cc: &eframe::CreationContext<'_>,
        audio: Arc<Audio>,
        words: Vec<Word>,
        suggestions: Vec<Suggestion>,
        title: String,
        bundled: bool,
    ) -> Self {
        let mut visuals = egui::Visuals::dark();
        visuals.panel_fill = BG;
        visuals.override_text_color = Some(TEXT);
        visuals.widgets.inactive.bg_fill = SURFACE;
        visuals.widgets.hovered.bg_fill = GHOST;
        visuals.widgets.active.bg_fill = GHOST;
        visuals.selection.bg_fill = GHOST;
        cc.egui_ctx.set_visuals(visuals);
        let transport = Arc::new(Mutex::new(Transport {
            plan: Plan(vec![]),
            decoded: None,
            position: 0.0,
            playing: false,
            stop: None,
        }));
        let (stream, status) = match playback::start(audio.clone(), transport.clone()) {
            Ok(stream) => (Some(stream), "Original audio stays untouched.".to_owned()),
            Err(error) => (None, format!("Audio output unavailable: {error}")),
        };
        let (prepare, jobs) = mpsc::channel::<Vec<Cut>>();
        let (results, prepared) = mpsc::channel();
        let worker_audio = audio.clone();
        let ctx = cc.egui_ctx.clone();
        std::thread::spawn(move || {
            while let Ok(request) = jobs.recv() {
                let request = jobs.try_iter().last().unwrap_or(request);
                let joins = request
                    .into_iter()
                    .flat_map(|cut| Plan::build(&worker_audio, &[cut], &[]).0)
                    .collect();
                if results.send(joins).is_err() {
                    break;
                }
                ctx.request_repaint();
            }
        });
        let peaks = (0..220)
            .map(|i| {
                let start = audio.frames.len() * i / 220;
                let end = audio.frames.len() * (i + 1) / 220;
                audio.frames[start..end]
                    .iter()
                    .fold(0.0_f32, |max, f| max.max(f[0].abs().max(f[1].abs())))
            })
            .collect();
        let session = Session::new(suggestions.len());
        let codec_worker = codec::Worker::start(audio.clone(), bundled, cc.egui_ctx.clone());
        let editor = Self {
            audio,
            words,
            suggestions,
            session,
            title,
            transport,
            stream,
            status,
            selection: None,
            peaks,
            cache: Vec::new(),
            prepare,
            prepared,
            codec: Codec::Crossfade,
            codec_worker,
            codec_track: None,
            codec_revision: 0,
            codec_busy: false,
            pending_audition: None,
            token_anchor: None,
            token_selection: None,
            #[cfg(feature = "fish")]
            fish: None,
        };
        editor.queue();
        editor
    }

    fn queue(&self) {
        if let Some(i) = self.session.focus {
            let cuts = self
                .session
                .pending_from(i)
                .take(3)
                .map(|i| self.suggestions[i].cut)
                .collect();
            let _ = self.prepare.send(cuts);
        }
    }

    fn cuts(&self) -> Vec<Cut> {
        self.suggestions
            .iter()
            .zip(&self.session.decisions)
            .filter(|(_, d)| **d == Decision::Accepted)
            .map(|(s, _)| s.cut)
            .chain(self.session.manual.iter().copied())
            .collect()
    }

    fn update_plan(&mut self, audition: Option<Cut>) {
        let cuts = self.cuts();
        if self.codec == Codec::Crossfade {
            let plan = Plan::build(&self.audio, &cuts, &self.cache);
            let mut t = self.transport.lock().unwrap();
            t.plan = plan;
            t.decoded = None;
            drop(t);
            if let Some(cut) = audition {
                self.audition(cut);
            }
        } else {
            let mut t = self.transport.lock().unwrap();
            t.playing = false;
            t.decoded = None;
            drop(t);
            self.pending_audition = audition;
            self.codec_busy = true;
            self.send_codec(cuts);
        }
    }

    fn send_codec(&mut self, cuts: Vec<Cut>) {
        self.codec_revision += 1;
        if self
            .codec_worker
            .jobs
            .send(codec::Job {
                revision: self.codec_revision,
                codec: self.codec,
                cuts,
            })
            .is_err()
        {
            self.status = "Codec worker stopped unexpectedly".into();
            self.codec_busy = false;
        }
    }

    fn choose_codec(&mut self, codec: Codec) {
        self.codec = codec;
        self.codec_track = None;
        self.codec_busy = false;
        self.pending_audition = None;
        self.token_selection = None;
        self.token_anchor = None;
        self.transport.lock().unwrap().playing = false;
        self.status = if codec == Codec::Crossfade {
            self.send_codec(Vec::new());
            "Crossfade preview • original PCM with short fades".into()
        } else {
            format!("Preparing {codec} token frames and preview…")
        };
        self.update_plan(None);
    }

    fn poll_codec(&mut self) {
        while let Ok((revision, event)) = self.codec_worker.results.try_recv() {
            if revision != self.codec_revision {
                continue;
            }
            match event {
                codec::ResultEvent::Track(track) => self.codec_track = Some(track),
                codec::ResultEvent::Ready(decoded) => {
                    self.transport.lock().unwrap().decoded = Some(decoded);
                    self.codec_busy = false;
                    self.status = format!(
                        "{} decoded • preview uses token frames, not fades",
                        self.codec
                    );
                    if let Some(cut) = self.pending_audition.take() {
                        self.audition(cut);
                    }
                }
                codec::ResultEvent::Error(error) => {
                    self.pending_audition = None;
                    self.codec_busy = false;
                    self.status = format!("{}: {error}", self.codec);
                }
            }
        }
    }

    fn can_preview(&self) -> bool {
        self.codec == Codec::Crossfade || self.transport.lock().unwrap().decoded.is_some()
    }

    fn seek(&self, time: f64) {
        let mut t = self.transport.lock().unwrap();
        t.position = self.audio.at(time) as f64;
        t.stop = None;
    }

    fn toggle(&self) {
        if self.stream.is_none() || !self.can_preview() {
            return;
        }
        let mut t = self.transport.lock().unwrap();
        if t.position >= self.audio.frames.len() as f64 {
            t.position = 0.0;
        }
        t.stop = None;
        t.playing = !t.playing;
    }

    fn audition(&self, cut: Cut) {
        let mut t = self.transport.lock().unwrap();
        t.position = self.audio.at((cut.start - 1.0).max(0.0)) as f64;
        t.stop = Some(self.audio.at(cut.end + 0.65) as f64);
        t.playing = self.stream.is_some();
    }

    fn log_decision(&self, action: &str, suggestion: Suggestion) -> crate::AnyResult<()> {
        let cut = suggestion.cut;
        let overlaps = self
            .words
            .iter()
            .filter(|w| {
                (Cut {
                    start: w.start,
                    end: w.end,
                })
                .overlaps(cut)
            })
            .count();
        let event = serde_json::json!({
            "schema": 1, "timestamp_ms": SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis(),
            "action": action, "kind": suggestion.kind, "start": cut.start, "end": cut.end,
            "context": { "overlapping_words": overlaps, "cut_duration": cut.duration(),
                "recording_duration": self.audio.duration(), "accepted_cuts": self.cuts().len() }
        });
        let path = std::env::var_os("TAB_AUDIO_FEEDBACK")
            .unwrap_or_else(|| "tab-audio-feedback.jsonl".into());
        let mut file = OpenOptions::new().create(true).append(true).open(path)?;
        file.write_all(format!("{event}\n").as_bytes())?;
        Ok(())
    }

    fn decide(&mut self, decision: Decision) {
        let Some(index) = self.session.decide(decision) else {
            return;
        };
        let s = self.suggestions[index];
        let action = if decision == Decision::Accepted {
            self.status = format!(
                "Applied {} • {}",
                s.kind.label().to_lowercase(),
                if self.codec == Codec::Crossfade {
                    "previewing the join"
                } else {
                    "decoding token splice…"
                }
            );
            self.update_plan(Some(s.cut));
            "accept"
        } else {
            self.status = format!("Skipped {}", s.kind.label().to_lowercase());
            "skip"
        };
        if let Err(e) = self.log_decision(action, s) {
            self.status
                .push_str(&format!(" • feedback log unavailable: {e}"));
        }
        self.selection = None;
        self.token_selection = None;
        self.token_anchor = None;
        self.queue();
    }

    fn undo(&mut self) {
        self.session.undo();
        self.token_selection = None;
        self.token_anchor = None;
        self.update_plan(None);
        self.transport.lock().unwrap().playing = false;
        if let Some(i) = self.session.focus {
            self.seek(self.suggestions[i].cut.start);
        }
        self.queue();
        self.status = "Undo • edit queue updated".to_owned();
    }

    fn manual(&mut self) {
        if let Some((a, b)) = self.token_selection.take()
            && let Some(track) = &self.codec_track
        {
            let cut = Cut {
                start: track.time(a.min(b)),
                end: track.time(a.max(b) + 1),
            };
            self.session.add_manual(cut);
            self.status = format!(
                "Cut {} selected token frame(s) • decoding…",
                a.abs_diff(b) + 1
            );
            self.update_plan(Some(cut));
            return;
        }
        if let Some((a, b)) = self.selection.take() {
            let cut = Cut {
                start: self.words[a.min(b)].start,
                end: self.words[a.max(b)].end,
            };
            self.session.add_manual(cut);
            self.status = format!("Manually cut {} selected word(s)", a.abs_diff(b) + 1);
            self.update_plan(Some(cut));
        }
    }

    fn export(&mut self) {
        let path = std::env::var_os("TAB_AUDIO_EXPORT").unwrap_or_else(|| {
            match self.codec {
                Codec::Crossfade => "tab-audio-edited.wav",
                Codec::Mimi => "tab-audio-mimi.wav",
                Codec::SpeechTokenizer => "tab-audio-speechtokenizer.wav",
            }
            .into()
        });
        let decoded = self.transport.lock().unwrap().decoded.clone();
        if self.codec != Codec::Crossfade && decoded.is_none() {
            return;
        }
        let result = File::create_new(&path)
            .map_err(hound::Error::from)
            .and_then(|f| match decoded {
                Some(take) => Plan(vec![]).write(&take.audio, f),
                None => Plan::build(&self.audio, &self.cuts(), &self.cache).write(&self.audio, f),
            });
        self.status = match result {
            Ok(()) => format!("Exported {}", std::path::Path::new(&path).display()),
            Err(e) => format!("Export failed: {e}"),
        };
    }

    #[cfg(feature = "fish")]
    fn fish_infill(&mut self, ctx: &Context, cut: Cut) {
        let (send, receive) = mpsc::channel();
        self.fish = Some(receive);
        let audio = self.audio.clone();
        let words = self.words.clone();
        let ctx = ctx.clone();
        self.status = "Fish Audio is rendering this suggestion as a separate take…".to_owned();
        std::thread::spawn(move || {
            let result = crate::ml::infill(&audio, &words, &Plan(vec![]), cut)
                .and_then(|wav| Ok(File::create_new("tab-audio-infill.wav")?.write_all(&wav)?));
            let _ = send.send(result.map_err(|e| e.to_string()));
            ctx.request_repaint();
        });
    }

    fn shortcuts(&mut self, ctx: &Context) {
        ctx.memory_mut(|m| m.move_focus(egui::FocusDirection::None));
        for action in ctx.input_mut(|i| Shortcut::consume(&mut i.events)) {
            match action {
                Shortcut::Accept => self.decide(Decision::Accepted),
                Shortcut::Previous => {
                    self.session.previous();
                    self.token_anchor = None;
                    self.token_selection = None;
                    self.queue();
                }
                Shortcut::Skip => self.decide(Decision::Skipped),
                Shortcut::Undo => self.undo(),
                Shortcut::Play => self.toggle(),
                Shortcut::Delete => self.manual(),
            }
        }
    }

    fn display_cut(&self, cut: Cut) -> Cut {
        self.codec_track.as_ref().map_or(cut, |track| {
            let range = track.range(cut);
            Cut {
                start: track.time(range.start),
                end: track.time(range.end),
            }
        })
    }

    fn codec_strip(&mut self, ui: &mut Ui, position: f64) {
        let mut selected = self.codec;
        ui.horizontal(|ui| {
            ui.label(caption("PREVIEW ENGINE", MUTED));
            egui::ComboBox::from_id_salt("codec")
                .selected_text(self.codec.to_string())
                .show_ui(ui, |ui| {
                    for engine in [Codec::Crossfade, Codec::Mimi, Codec::SpeechTokenizer] {
                        ui.add_enabled_ui(engine.available(), |ui| {
                            ui.selectable_value(&mut selected, engine, engine.to_string())
                                .on_disabled_hover_text(
                                    "Configure the local model; see the README.",
                                );
                        });
                    }
                });
            if let Some(track) = &self.codec_track {
                ui.label(caption(
                    format!(
                        "{} FRAMES/S  •  {} CODEBOOKS  •  {:.2} KBPS",
                        track.spec.fps(),
                        track.spec.codebooks,
                        track.spec.bitrate() / 1000.0,
                    ),
                    VIOLET,
                ));
            } else {
                ui.label(caption(
                    if self.codec == Codec::Crossfade {
                        "PCM BASELINE  /  NO TOKENS"
                    } else if self.codec_busy {
                        "ENCODING FRAMES…"
                    } else {
                        "NO TOKEN TRACK"
                    },
                    MUTED,
                ));
            }
        });
        if selected != self.codec {
            self.choose_codec(selected);
        }
        let Some(track) = &self.codec_track else {
            return;
        };
        if track.frames.is_empty() {
            return;
        }
        let cuts: Vec<_> = self.cuts().into_iter().map(|c| track.range(c)).collect();
        let focus = self
            .session
            .focus
            .map(|i| track.range(self.suggestions[i].cut));
        let center = self.token_anchor.unwrap_or_else(|| {
            focus
                .as_ref()
                .map_or(position * track.spec.fps(), |r| r.start as f64)
                / track.spec.fps()
        });
        let len = track.frames.len();
        let visible = ((track.spec.fps() * 3.1).round() as usize).min(len);
        let start = ((center * track.spec.fps()) as usize)
            .saturating_sub(visible / 3)
            .min(len - visible);
        let end = start + visible;
        ui.add_space(7.0);
        ui.horizontal(|ui| {
            ui.label(caption(
                format!(
                    "TOKEN STRIP  /  {:04}–{:04}  /  {} TOTAL",
                    start,
                    end - 1,
                    len
                ),
                TEXT,
            ));
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                ui.label(caption(
                    "VIOLET: NEXT   MINT: CUT   CLICK / SHIFT+CLICK: SELECT",
                    MUTED,
                ));
            });
        });
        ui.add_space(5.0);
        let (rect, response) =
            ui.allocate_exact_size(vec2(ui.available_width(), 61.0), Sense::click());
        let painter = ui.painter_at(rect);
        painter.rect_filled(rect, 4.0, BG);
        let width = rect.width() / visible as f32;
        let row = rect.height() / track.spec.codebooks as f32;
        let hovered = response
            .hover_pos()
            .map(|p| (start + ((p.x - rect.left()) / width) as usize).min(end - 1));
        for (i, frame) in track.frames.iter().enumerate().take(end).skip(start) {
            let picked = self
                .token_selection
                .is_some_and(|(a, b)| (a.min(b)..=a.max(b)).contains(&i));
            let removed = cuts.iter().any(|r| r.contains(&i));
            let pending = focus.as_ref().is_some_and(|r| r.contains(&i));
            let x = rect.left() + (i - start) as f32 * width;
            for (book, &id) in frame.iter().enumerate() {
                let tone = (id % 41) as u8;
                let color = if picked {
                    Color32::from_rgb(215, 157 + tone, 110)
                } else if removed {
                    Color32::from_rgb(59 + tone, 148 + tone, 123 + tone)
                } else if pending {
                    Color32::from_rgb(110 + tone, 82 + tone, 168 + tone)
                } else {
                    Color32::from_rgb(52 + tone, 47 + tone, 80 + tone)
                };
                painter.rect_filled(
                    egui::Rect::from_min_size(
                        pos2(x + 0.65, rect.top() + book as f32 * row + 0.55),
                        vec2((width - 1.3).max(0.6), row - 1.1),
                    ),
                    0.0,
                    color,
                );
            }
            if hovered == Some(i) {
                painter.line_segment(
                    [pos2(x, rect.top()), pos2(x, rect.bottom())],
                    Stroke::new(1.0_f32, TEXT),
                );
            }
        }
        if let Some(i) = hovered {
            let word = self.words.iter().find(|word| {
                track
                    .range(Cut {
                        start: word.start,
                        end: word.end,
                    })
                    .contains(&i)
            });
            let text = word.map_or_else(
                || "no aligned word".to_owned(),
                |w| {
                    format!(
                        "“{}” · {} frame(s)",
                        w.text,
                        track
                            .range(Cut {
                                start: w.start,
                                end: w.end
                            })
                            .len()
                    )
                },
            );
            response.clone().on_hover_text(format!(
                "Frame {i} · {}–{} · {text}\nRVQ IDs: {:?}",
                clock(track.time(i)),
                clock(track.time(i + 1)),
                track.frames[i]
            ));
            if response.clicked() {
                let shift = ui.input(|i| i.modifiers.shift);
                self.token_selection = Some((
                    if shift {
                        self.token_selection.map_or(i, |(first, _)| first)
                    } else {
                        i
                    },
                    i,
                ));
                self.selection = None;
                self.seek(track.time(i));
            }
        }
        ui.add_space(5.0);
        let aligned = self
            .words
            .iter()
            .filter(|w| w.start < track.time(end) && w.end > track.time(start))
            .take(7)
            .map(|w| {
                format!(
                    "{} · {}",
                    w.text,
                    track
                        .range(Cut {
                            start: w.start,
                            end: w.end
                        })
                        .len()
                )
            })
            .collect::<Vec<_>>()
            .join("    ");
        let summary = self.token_selection.map_or_else(
            || format!("FRAMES PER WORD   {aligned}"),
            |(a, b)| {
                format!(
                    "SELECTED {} FRAME(S)  /  DELETE TO SPLICE",
                    a.abs_diff(b) + 1
                )
            },
        );
        ui.label(caption(summary, MUTED));
    }

    fn waveform(&mut self, ui: &mut Ui, position: f64) {
        let (rect, response) =
            ui.allocate_exact_size(vec2(ui.available_width(), 69.0), Sense::click());
        let painter = ui.painter_at(rect);
        painter.rect_filled(rect, 7.0, BG);
        let dx = rect.width() / self.peaks.len() as f32;
        let duration = self.audio.duration().max(0.001);
        let mid = rect.center().y;
        let cuts: Vec<_> = self
            .cuts()
            .into_iter()
            .map(|cut| self.display_cut(cut))
            .collect();
        let focus = self
            .session
            .focus
            .map(|i| self.display_cut(self.suggestions[i].cut));
        for (i, peak) in self.peaks.iter().enumerate() {
            let t = i as f64 / self.peaks.len() as f64 * duration;
            let x = rect.left() + (i as f32 + 0.5) * dx;
            let h = 1.0 + peak.sqrt() * 27.0;
            let within = |c: Cut| t >= c.start && t < c.end;
            let color = if cuts.iter().copied().any(within) {
                MINT
            } else if focus.is_some_and(within) {
                VIOLET
            } else {
                Color32::from_rgb(97, 83, 138)
            };
            painter.line_segment(
                [pos2(x, mid - h), pos2(x, mid + h)],
                Stroke::new(dx.min(2.3) * 0.72, color),
            );
        }
        let cursor = rect.left() + rect.width() * (position / duration).clamp(0.0, 1.0) as f32;
        painter.line_segment(
            [pos2(cursor, rect.top()), pos2(cursor, rect.bottom())],
            Stroke::new(1.5_f32, TEXT),
        );
        if response.clicked()
            && let Some(at) = response.interact_pointer_pos()
        {
            let time = f64::from((at.x - rect.left()) / rect.width()) * duration;
            self.token_anchor = Some(time);
            self.token_selection = None;
            self.seek(time);
        }
    }

    fn transcript(&mut self, ui: &mut Ui, position: f64, height: f32) {
        let cuts = self.cuts();
        let mut last = None;
        let mut click = None;
        let mut focus = None;
        egui::ScrollArea::vertical()
            .id_salt("transcript")
            .max_height(height)
            .auto_shrink([false; 2])
            .show(ui, |ui| {
                for (i, w) in self.words.iter().enumerate() {
                    if last == Some(w.paragraph) {
                        continue;
                    }
                    last = Some(w.paragraph);
                    let group = self.words[i..]
                        .iter()
                        .take_while(|w| w.paragraph == last.unwrap());
                    ui.horizontal_wrapped(|ui| {
                        ui.spacing_mut().item_spacing = vec2(5.0, 10.0);
                        for (i, w) in (i..).zip(group) {
                            let span = Cut {
                                start: w.start,
                                end: w.end,
                            };
                            let accepted = cuts.iter().any(|c| c.overlaps(span));
                            let ghost = self
                                .suggestions
                                .iter()
                                .enumerate()
                                .find(|(j, s)| {
                                    self.session.decisions[*j] == Decision::Pending
                                        && s.cut.overlaps(span)
                                })
                                .map(|(j, _)| j);
                            let focused = ghost.is_some() && ghost == self.session.focus;
                            let selected = self
                                .selection
                                .is_some_and(|(a, b)| (a.min(b)..=a.max(b)).contains(&i));
                            let color = if accepted {
                                MINT
                            } else if ghost.is_some() || selected {
                                VIOLET
                            } else {
                                TEXT
                            };
                            let mut label = RichText::new(&w.text).size(19.0).color(color);
                            if accepted || ghost.is_some() {
                                label = label.strikethrough();
                            }
                            if focused || selected {
                                label = label.background_color(GHOST);
                            }
                            if w.start <= position && position < w.end {
                                label = label.underline();
                            }
                            let response = ui.add(egui::Label::new(label).sense(Sense::click()));
                            if response.clicked() {
                                click = Some(i);
                            }
                            for (j, s) in self.suggestions.iter().enumerate() {
                                if matches!(s.kind, Kind::Pause | Kind::Breath)
                                    && w.end <= s.cut.start
                                    && self
                                        .words
                                        .get(i + 1)
                                        .is_some_and(|next| next.start >= s.cut.end)
                                {
                                    let state = self.session.decisions[j];
                                    if state != Decision::Skipped {
                                        let caption = if s.kind == Kind::Pause {
                                            "pause"
                                        } else {
                                            "breath"
                                        };
                                        let tag = RichText::new(format!(
                                            "  {caption} {:.1}s  ",
                                            s.cut.duration()
                                        ))
                                        .size(11.0)
                                        .color(if state == Decision::Accepted {
                                            MINT
                                        } else {
                                            VIOLET
                                        })
                                        .background_color(GHOST);
                                        if ui
                                            .add(egui::Label::new(tag).sense(Sense::click()))
                                            .clicked()
                                            && state == Decision::Pending
                                        {
                                            focus = Some(j);
                                        }
                                    }
                                }
                            }
                        }
                    });
                    ui.add_space(18.0);
                }
            });
        if let Some(j) = focus {
            self.session.focus = Some(j);
            self.token_anchor = None;
            self.token_selection = None;
            self.queue();
        }
        if let Some(i) = click {
            self.token_anchor = Some(self.words[i].start);
            self.token_selection = None;
            if ui.input(|input| input.modifiers.shift) {
                self.selection = Some((self.selection.map_or(i, |(start, _)| start), i));
            } else {
                self.selection = Some((i, i));
                self.seek(self.words[i].start);
            }
        }
    }

    fn inspector(&mut self, ui: &mut Ui) {
        panel().show(ui, |ui| {
            ui.set_width(ui.available_width());
            ui.label(caption("SUGGESTION QUEUE", VIOLET));
            ui.add_space(9.0);
            let pending = self
                .session
                .decisions
                .iter()
                .filter(|&&d| d == Decision::Pending)
                .count();
            ui.label(
                RichText::new(format!("{pending} to review"))
                    .size(26.0)
                    .strong(),
            );
            ui.add_space(12.0);
            ui.separator();
            ui.add_space(13.0);
            if let Some(i) = self.session.focus {
                let s = self.suggestions[i];
                ui.label(caption(format!("NEXT FIX  /  {:02}", i + 1), MUTED));
                ui.add_space(7.0);
                ui.label(
                    RichText::new(s.kind.label())
                        .size(22.0)
                        .color(VIOLET)
                        .strong(),
                );
                ui.label(
                    RichText::new(format!("{}  –  {}", clock(s.cut.start), clock(s.cut.end)))
                        .monospace()
                        .color(MUTED),
                );
                ui.add_space(8.0);
                ui.label(
                    RichText::new(match s.kind {
                        Kind::Filler => {
                            "Remove a hesitation without touching the surrounding words."
                        }
                        Kind::Pause => "Tighten the gap while keeping a natural beat.",
                        Kind::Retake => "Drop the first attempt and keep the clean restart.",
                        Kind::Breath => "Trim low-level noise between spoken words.",
                    })
                    .size(14.0)
                    .color(MUTED),
                );
                ui.add_space(16.0);
                if ui
                    .add_sized(
                        [ui.available_width(), 34.0],
                        egui::Button::new(RichText::new("Tab    Apply & next").strong().color(BG))
                            .fill(VIOLET),
                    )
                    .clicked()
                {
                    self.decide(Decision::Accepted);
                }
                ui.add_space(5.0);
                if ui
                    .add_sized(
                        [ui.available_width(), 28.0],
                        egui::Button::new("Esc    Skip"),
                    )
                    .clicked()
                {
                    self.decide(Decision::Skipped);
                }
                #[cfg(feature = "fish")]
                if s.kind == Kind::Retake
                    && std::env::var_os("FISH_API_KEY").is_some()
                    && ui
                        .add_enabled(
                            self.fish.is_none(),
                            egui::Button::new("Send take to Fish Audio to infill"),
                        )
                        .clicked()
                {
                    self.fish_infill(ui.ctx(), s.cut);
                }
            } else {
                ui.label(
                    RichText::new("Queue complete")
                        .size(21.0)
                        .color(MINT)
                        .strong(),
                );
                ui.label(
                    RichText::new("Listen back, make a manual cut, or export the edited take.")
                        .color(MUTED),
                );
            }
        });
        ui.add_space(13.0);
        panel().show(ui, |ui| {
            ui.set_width(ui.available_width());
            ui.label(caption("QUICK KEYS", MUTED));
            ui.add_space(9.0);
            for (key, label) in [
                ("Shift + Tab", "Previous fix"),
                ("Space", "Play / pause"),
                ("Ctrl + Z", "Undo"),
                ("Shift + Click", "Select word range"),
                ("Delete", "Cut selected words"),
            ] {
                ui.horizontal(|ui| {
                    ui.label(RichText::new(key).monospace().color(VIOLET));
                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        ui.label(label);
                    });
                });
            }
        });
    }
}

impl eframe::App for Editor {
    fn update(&mut self, ctx: &Context, _frame: &mut eframe::Frame) {
        if let Some(joins) = self.prepared.try_iter().last() {
            self.cache = joins;
        }
        self.poll_codec();
        #[cfg(feature = "fish")]
        if let Some(result) = self.fish.as_ref().and_then(|job| job.try_recv().ok()) {
            self.status = match result {
                Ok(()) => "Exported Fish infill to tab-audio-infill.wav".to_owned(),
                Err(e) => format!("Fish infill failed: {e}"),
            };
            self.fish = None;
        }
        self.shortcuts(ctx);
        let (position, playing) = {
            let t = self.transport.lock().unwrap();
            (self.audio.time(t.position as usize), t.playing)
        };
        if playing {
            ctx.request_repaint_after(Duration::from_millis(24));
        }
        egui::CentralPanel::default()
            .frame(Frame::new().fill(BG).inner_margin(Margin::same(24)))
            .show(ctx, |ui| {
                ui.horizontal(|ui| {
                    ui.label(
                        RichText::new("◈  TAB AUDIO")
                            .size(19.0)
                            .color(VIOLET)
                            .strong(),
                    );
                    ui.label(caption(" /  LOCAL AUDIO STUDIO", MUTED));
                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        if ui
                            .add_enabled(
                                self.can_preview(),
                                egui::Button::new(
                                    RichText::new("Export WAV  ↗").color(BG).strong(),
                                )
                                .fill(MINT),
                            )
                            .clicked()
                        {
                            self.export();
                        }
                    });
                });
                ui.add_space(16.0);
                ui.separator();
                ui.add_space(13.0);
                ui.label(caption("01  /  RECORDING", MINT));
                ui.label(RichText::new(&self.title).size(34.0).strong());
                ui.add_space(12.0);
                panel().show(ui, |ui| {
                    ui.horizontal(|ui| {
                        if ui
                            .add_enabled(
                                self.stream.is_some() && self.can_preview(),
                                egui::Button::new(if playing { "Pause" } else { "Play" }),
                            )
                            .clicked()
                        {
                            self.toggle();
                        }
                        ui.label(
                            RichText::new(format!(
                                "{}  /  {}",
                                clock(position),
                                clock(self.audio.duration())
                            ))
                            .monospace()
                            .color(MUTED),
                        );
                        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                            let cuts = self.cuts().len();
                            ui.label(caption(
                                format!(
                                    "{cuts} CUTS  •  {}",
                                    if self.codec_busy {
                                        "DECODING".into()
                                    } else {
                                        self.codec.to_string().to_uppercase()
                                    }
                                ),
                                MINT,
                            ));
                        });
                    });
                    ui.add_space(8.0);
                    self.waveform(ui, position);
                    ui.add_space(11.0);
                    self.codec_strip(ui, position);
                });
                ui.add_space(15.0);
                let bottom = ui.available_height() - 34.0;
                ui.horizontal_top(|ui| {
                    let inspector_width = (ui.available_width() * 0.29).clamp(235.0, 315.0);
                    let left_width = ui.available_width() - inspector_width - 14.0;
                    ui.allocate_ui_with_layout(
                        vec2(left_width, bottom),
                        Layout::top_down(Align::Min),
                        |ui| {
                            ui.set_width(left_width);
                            panel().show(ui, |ui| {
                                ui.set_width(ui.available_width());
                                ui.label(caption("TRANSCRIPT  /  CLICK ANY WORD TO SEEK", MUTED));
                                ui.add_space(16.0);
                                self.transcript(ui, position, (bottom - 65.0).max(70.0));
                            });
                        },
                    );
                    ui.add_space(6.0);
                    ui.allocate_ui_with_layout(
                        vec2(inspector_width, bottom),
                        Layout::top_down(Align::Min),
                        |ui| {
                            egui::ScrollArea::vertical()
                                .id_salt("inspector")
                                .max_height(bottom.max(80.0))
                                .auto_shrink([false, true])
                                .show(ui, |ui| self.inspector(ui));
                        },
                    );
                });
                ui.add_space(11.0);
                ui.label(RichText::new(&self.status).color(MUTED).size(13.0));
            });
    }
}

fn panel() -> Frame {
    Frame::new()
        .inner_margin(Margin::same(15))
        .fill(SURFACE)
        .corner_radius(9)
        .stroke(Stroke::new(1.0_f32, BORDER))
}

fn caption(text: impl Into<String>, color: Color32) -> RichText {
    RichText::new(text)
        .monospace()
        .size(12.0)
        .color(color)
        .strong()
}

fn clock(seconds: f64) -> String {
    let centis = (seconds.max(0.0) * 100.0) as u64;
    format!(
        "{:02}:{:02}.{:02}",
        centis / 6000,
        (centis / 100) % 60,
        centis % 100
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tab_shortcuts_ignore_repeat_and_keep_rapid_presses_in_order() {
        let event = |key, repeat, modifiers| egui::Event::Key {
            key,
            physical_key: None,
            pressed: true,
            repeat,
            modifiers,
        };
        let mut events = vec![
            event(Key::Tab, false, Modifiers::NONE),
            event(Key::Tab, true, Modifiers::NONE),
            event(Key::Tab, false, Modifiers::SHIFT),
            event(Key::Tab, false, Modifiers::NONE),
            event(Key::Escape, false, Modifiers::NONE),
            event(Key::Z, false, Modifiers::CTRL.plus(Modifiers::COMMAND)),
            event(Key::A, false, Modifiers::NONE),
        ];
        assert_eq!(
            Shortcut::consume(&mut events),
            [
                Shortcut::Accept,
                Shortcut::Previous,
                Shortcut::Accept,
                Shortcut::Skip,
                Shortcut::Undo,
            ]
        );
        assert_eq!(events.len(), 1);
    }
}
