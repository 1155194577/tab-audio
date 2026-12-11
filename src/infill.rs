use crate::{
    audio::{Audio, Frame},
    edit::{Cut, Word},
};
use std::ops::Range;

#[derive(Clone, Debug, PartialEq, serde::Deserialize, serde::Serialize)]
pub struct Insert {
    pub text: String,
    pub source: Option<Range<usize>>,
}

pub trait Infill {
    fn resolve(&self, text: &str, near: f64) -> Option<Range<usize>>;
}

pub struct Clip<'a> {
    pub audio: &'a Audio,
    pub words: &'a [Word],
}

fn normalize(text: &str) -> String {
    text.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

impl Infill for Clip<'_> {
    fn resolve(&self, text: &str, near: f64) -> Option<Range<usize>> {
        let key = normalize(text);
        if key.is_empty() {
            return None;
        }
        self.words
            .iter()
            .filter(|word| normalize(&word.text) == key)
            .filter_map(|word| {
                let range = self.audio.at(word.start)..self.audio.at(word.end);
                (!range.is_empty()).then_some(((word.start - near).abs(), range))
            })
            .min_by(|(a, _), (b, _)| a.total_cmp(b))
            .map(|(_, range)| range)
    }
}

#[derive(Clone, Debug, PartialEq, serde::Deserialize, serde::Serialize)]
pub struct Proposal {
    pub boundary: usize,
    pub at: f64,
    pub cut: Option<Cut>,
    pub words: Vec<Insert>,
    pub removed: Vec<(usize, usize)>,
    pub anchor: Option<((usize, usize), bool)>,
}

pub struct Span {
    pub id: (usize, usize),
    pub boundary: usize,
    pub text: String,
    pub frames: Range<usize>,
    pub pending: bool,
}

pub struct Timeline {
    pub audio: Audio,
    pub inserts: Vec<Span>,
    offsets: Vec<(usize, usize)>,
}

impl Timeline {
    pub fn new<'a>(
        audio: &Audio,
        edits: impl Iterator<Item = (usize, &'a Proposal)>,
    ) -> Option<Self> {
        let edits: Vec<_> = edits.collect();
        if !edits.iter().any(|(_, edit)| !edit.words.is_empty()) {
            return None;
        }
        let removed: std::collections::BTreeSet<_> = edits
            .iter()
            .flat_map(|(_, edit)| edit.removed.iter().copied())
            .collect();
        let mut ordered = Vec::new();
        for (id, edit) in edits {
            let at = audio.at(edit.at);
            let index = edit
                .anchor
                .and_then(|(anchor, after)| {
                    ordered
                        .iter()
                        .position(|(id, _, _, _)| *id == anchor)
                        .map(|index| index + usize::from(after))
                })
                .unwrap_or_else(|| ordered.partition_point(|(_, frame, _, _)| *frame <= at));
            ordered.splice(
                index..index,
                edit.words
                    .iter()
                    .enumerate()
                    .map(|(i, word)| ((id, i), at, edit.boundary, word)),
            );
        }
        let mut frames: Vec<Frame> = Vec::new();
        let mut inserts = Vec::new();
        let mut offsets = Vec::new();
        let mut last = 0;
        for (id, at, boundary, word) in ordered {
            if removed.contains(&id) {
                continue;
            }
            frames.extend_from_slice(&audio.frames[last..at]);
            last = at;
            let start = frames.len();
            if let Some(source) = &word.source {
                let fade = (audio.rate as usize / 125).min(source.len() / 2);
                frames.extend(
                    audio.frames[source.clone()]
                        .iter()
                        .enumerate()
                        .map(|(i, f)| {
                            let gain = (i + 1).min(source.len() - i).min(fade + 1) as f32
                                / (fade + 1) as f32;
                            [f[0] * gain, f[1] * gain]
                        }),
                );
            } else {
                frames.push([0.0; 2]);
            }
            inserts.push(Span {
                id,
                boundary,
                text: word.text.clone(),
                frames: start..frames.len(),
                pending: word.source.is_none(),
            });
            offsets.push((at, frames.len() - at));
        }
        if inserts.is_empty() {
            return None;
        }
        frames.extend_from_slice(&audio.frames[last..]);
        Some(Self {
            audio: Audio {
                frames,
                rate: audio.rate,
                channels: audio.channels,
            },
            inserts,
            offsets,
        })
    }

    pub fn frame(&self, source: usize, after: bool) -> usize {
        let i = self
            .offsets
            .partition_point(|&(at, _)| at < source || (after && at == source));
        source
            + self
                .offsets
                .get(..i)
                .and_then(|items| items.last())
                .map_or(0, |&(_, offset)| offset)
    }

    pub fn source(&self, frame: usize) -> usize {
        let i = self
            .offsets
            .partition_point(|&(at, offset)| at + offset <= frame);
        let offset = self
            .offsets
            .get(..i)
            .and_then(|items| items.last())
            .map_or(0, |&(_, offset)| offset);
        self.offsets
            .get(i)
            .map_or(frame - offset, |&(at, _)| at.min(frame - offset))
    }

    pub fn cuts(&self, audio: &Audio, cuts: &[Cut], pending: bool) -> Vec<Cut> {
        let mut result = Vec::new();
        let mut add = |a, b| {
            if a < b {
                result.push(Cut {
                    start: self.audio.time(a),
                    end: self.audio.time(b),
                });
            }
        };
        for cut in cuts {
            let start = audio.at(cut.start);
            let end = audio.at(cut.end);
            let mut next = start;
            for &(at, _) in &self.offsets {
                if start < at && at < end && next < at {
                    add(self.frame(next, true), self.frame(at, false));
                    next = at;
                }
            }
            add(self.frame(next, true), self.frame(end, false));
        }
        if pending {
            for span in self.inserts.iter().filter(|span| span.pending) {
                add(span.frames.start, span.frames.end);
            }
        }
        result
    }
}

impl Proposal {
    pub fn new(
        words: &[Word],
        range: Range<usize>,
        trailing: bool,
        text: &str,
        backend: &impl Infill,
        anchor: Option<(&Span, f64, bool)>,
    ) -> Self {
        let boundary = anchor.map_or(range.start, |(span, _, _)| span.boundary);
        let cut = crate::transcript::selection_cut(words, range);
        let at = anchor.map(|(_, at, _)| at).unwrap_or_else(|| {
            cut.map_or_else(
                || {
                    if trailing {
                        boundary
                            .checked_sub(1)
                            .and_then(|i| words.get(i))
                            .map_or(0.0, |word| word.end)
                    } else {
                        words.get(boundary).map_or_else(
                            || words.last().map_or(0.0, |word| word.end),
                            |word| word.start,
                        )
                    }
                },
                |cut| cut.start,
            )
        });
        let words = text
            .split_whitespace()
            .map(|text| Insert {
                text: text.to_owned(),
                source: backend.resolve(text, at),
            })
            .collect();
        Self {
            boundary,
            at,
            cut,
            words,
            removed: Vec::new(),
            anchor: anchor.map(|(span, _, after)| (span.id, after)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replacement_resolves_the_closest_copy_and_leaves_novel_words_pending() {
        let audio = Audio::mono(vec![0.0; 50], 10);
        let words = [
            Word {
                text: "Yes!".into(),
                start: 0.0,
                end: 0.5,
                paragraph: 0,
            },
            Word {
                text: "yes".into(),
                start: 2.0,
                end: 2.5,
                paragraph: 0,
            },
            Word {
                text: "original".into(),
                start: 3.0,
                end: 4.0,
                paragraph: 0,
            },
        ];
        let clip = Clip {
            audio: &audio,
            words: &words,
        };
        let edit = Proposal::new(&words, 2..3, false, "YES, brand-new", &clip, None);
        assert_eq!(edit.boundary, 2);
        assert_eq!(edit.at, 3.0);
        let cut = edit.cut.unwrap();
        assert_eq!((cut.start, cut.end), (3.0, 4.0));
        assert_eq!(edit.words[0].source, Some(20..25));
        assert_eq!(edit.words[1].source, None);
    }

    #[test]
    fn inserted_frames_survive_replacement_cut_but_pending_frames_do_not_export() {
        let audio = Audio::mono(vec![0.5; 12], 10);
        let edit = Proposal {
            boundary: 0,
            at: 0.4,
            cut: Some(Cut {
                start: 0.4,
                end: 0.8,
            }),
            words: vec![
                Insert {
                    text: "copy".into(),
                    source: Some(0..2),
                },
                Insert {
                    text: "novel".into(),
                    source: None,
                },
            ],
            removed: vec![],
            anchor: None,
        };
        let timeline = Timeline::new(&audio, [(0, &edit)].into_iter()).unwrap();
        assert_eq!(timeline.frame(4, false), 4);
        assert_eq!(timeline.frame(4, true), 7);
        assert_eq!(timeline.source(5), 4);
        assert_eq!(timeline.source(8), 5);
        assert_eq!(timeline.audio.frames[4], [0.5, 0.5]);
        assert_eq!(timeline.audio.frames[6], [0.0, 0.0]);
        let cuts = timeline.cuts(&audio, &[edit.cut.unwrap()], true);
        assert_eq!((cuts[0].start, cuts[0].end), (0.7, 1.1));
        assert_eq!((cuts[1].start, cuts[1].end), (0.6, 0.7));
        let removal = Proposal {
            words: vec![],
            removed: vec![(0, 1)],
            ..edit
        };
        let without_pending =
            Timeline::new(&audio, [(0, &edit), (1, &removal)].into_iter()).unwrap();
        assert_eq!(without_pending.inserts.len(), 1);
    }
}
