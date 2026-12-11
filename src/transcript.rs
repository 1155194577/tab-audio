use crate::edit::{Cut, Word};
use eframe::egui::{Key, Rect};
use std::ops::Range;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CaretWord {
    pub index: usize,
    pub after: bool,
}

#[derive(Default)]
pub struct Cursor {
    pub caret: usize,
    anchor: Option<usize>,
    pub active: bool,
    trailing: bool,
    column: Option<f32>,
}

impl Cursor {
    pub fn place(&mut self, caret: usize, extend: bool) {
        self.place_with_affinity(caret, extend, false);
    }

    pub fn place_with_affinity(&mut self, caret: usize, extend: bool, trailing: bool) -> bool {
        let moved = !self.active || self.caret != caret;
        let selection = self.selection();
        self.anchor = (extend && self.active).then_some(self.anchor.unwrap_or(self.caret));
        self.caret = caret;
        self.active = true;
        self.trailing = trailing;
        self.column = None;
        moved || self.selection() != selection
    }

    pub fn select_all(&mut self, len: usize) {
        self.place(0, false);
        self.place(len, true);
    }

    pub fn selection(&self) -> Option<Range<usize>> {
        let anchor = self.anchor?;
        (anchor != self.caret).then_some(anchor.min(self.caret)..anchor.max(self.caret))
    }

    pub fn target(&self, len: usize) -> Option<CaretWord> {
        let index = self.boundary_word(len);
        (self.active && len > 0).then_some(CaretWord {
            index,
            after: self.caret > index,
        })
    }

    pub fn follow(&mut self, target: CaretWord, len: usize) -> bool {
        if self.selection().is_some() || self.target(len) == Some(target) {
            return false;
        }
        self.place_with_affinity(
            target.index + usize::from(target.after),
            false,
            target.after,
        );
        true
    }

    #[cfg(any(test, target_arch = "wasm32"))]
    pub fn align_to_visible_word(&mut self, words: &[Word], cuts: &[Cut]) {
        let Some(target) = self.target(words.len()) else {
            return;
        };
        if self.selection().is_some() || !is_removed(&words[target.index], cuts) {
            return;
        }
        let available = |i: &usize| !is_removed(&words[*i], cuts);
        if let Some(index) = (target.index + 1..words.len()).find(available) {
            self.place(index, false);
        } else if let Some(index) = (0..target.index).rev().find(available) {
            self.place_with_affinity(index + 1, false, true);
        }
    }

    fn boundary_word(&self, len: usize) -> usize {
        self.caret
            .saturating_sub(usize::from(self.trailing))
            .min(len.saturating_sub(1))
    }

    pub fn navigate(
        &mut self,
        key: Key,
        extend: bool,
        jump: bool,
        words: &[Word],
        cuts: &[Cut],
        rects: &[(usize, Rect)],
    ) -> bool {
        let previous = self.target(words.len());
        let caret = self.caret;
        let len = words.len();
        let boundary_word = self.boundary_word(len);
        let rect = visible_rect(rects, boundary_word);
        let on_row = |a: Rect, b: Rect| (a.center().y - b.center().y).abs() < 4.0;
        let mut trailing = false;
        let mut column = None;
        let next = match key {
            Key::ArrowRight if extend => {
                let next_word = self.adjacent(words, cuts, false);
                let end = next_word.map_or(len, |i| i + 1);
                let anchor = self
                    .anchor
                    .filter(|&anchor| caret < anchor && anchor <= end);
                trailing =
                    (next_word.is_some() || anchor.is_some()) && previous.is_some_and(|w| w.after);
                anchor.unwrap_or(end)
            }
            Key::ArrowLeft | Key::ArrowRight => {
                let backward = key == Key::ArrowLeft;
                if let Some(range) = self.selection().filter(|_| !extend) {
                    if backward { range.start } else { range.end }
                } else if let Some(i) = self.adjacent(words, cuts, backward) {
                    i + usize::from(!backward && !previous.is_some_and(|word| word.after))
                } else if backward {
                    0
                } else {
                    len
                }
            }
            Key::Home | Key::End if !jump => rect.map_or(caret, |(_, row)| {
                let mut words = rects.iter().filter(|(_, r)| on_row(*r, *row));
                if key == Key::Home {
                    words.next().map_or(caret, |(i, _)| *i)
                } else {
                    trailing = true;
                    words.next_back().map_or(caret, |(i, _)| *i + 1)
                }
            }),
            Key::Home => 0,
            Key::End => len,
            Key::ArrowUp | Key::ArrowDown => rect.map_or(caret, |(i, current)| {
                let x = self.column.unwrap_or_else(|| {
                    if caret > *i {
                        current.right()
                    } else {
                        current.left()
                    }
                });
                column = Some(x);
                let direction = if key == Key::ArrowUp { -1.0 } else { 1.0 };
                let distance = |r: Rect| (r.left() - x).abs().min((r.right() - x).abs());
                let destination = rects
                    .iter()
                    .filter(|(_, r)| (r.center().y - current.center().y) * direction >= 4.0)
                    .min_by(|(_, a), (_, b)| {
                        (a.center().y - current.center().y)
                            .abs()
                            .total_cmp(&(b.center().y - current.center().y).abs())
                            .then_with(|| distance(*a).total_cmp(&distance(*b)))
                    });
                if let Some((i, r)) = destination {
                    trailing = x > r.center().x;
                    *i + usize::from(trailing)
                } else {
                    let edge = if direction < 0.0 { 0 } else { len };
                    trailing = edge == caret && self.trailing;
                    edge
                }
            }),
            _ => return false,
        };
        let mut next = next;
        if key == Key::ArrowRight && !extend && !trailing {
            while next < len && is_removed(&words[next], cuts) {
                next += 1;
            }
        }
        let changed = self.place_with_affinity(next, extend, trailing);
        self.column = column;
        changed || previous != self.target(len)
    }

    pub fn adjacent(&self, words: &[Word], cuts: &[Cut], backward: bool) -> Option<usize> {
        let available = |&i: &usize| !is_removed(&words[i], cuts);
        if backward {
            (0..self.caret).rev().find(available)
        } else {
            (self.caret..words.len()).find(available)
        }
    }
}

/// The rendered rect of word `index`, or of the nearest visible word when it is cut and hidden.
pub fn visible_rect(rects: &[(usize, Rect)], index: usize) -> Option<&(usize, Rect)> {
    rects
        .iter()
        .find(|(i, _)| *i >= index)
        .or_else(|| rects.last())
}

/// Whether cuts cover the whole word, so the transcript hides it.
pub fn is_removed(word: &Word, cuts: &[Cut]) -> bool {
    let mut spans: Vec<_> = cuts
        .iter()
        .filter(|cut| cut.end > word.start && cut.start < word.end)
        .collect();
    spans.sort_by(|a, b| a.start.total_cmp(&b.start));
    let mut covered = word.start;
    for cut in spans {
        if cut.start > covered {
            return false;
        }
        covered = covered.max(cut.end);
    }
    covered >= word.end
}

pub fn is_cut(word: &Word, cuts: &[Cut]) -> bool {
    cuts.iter().any(|cut| {
        cut.overlaps(Cut {
            start: word.start,
            end: word.end,
        })
    })
}

pub fn playback_word(words: &[Word], cuts: &[Cut], time: f64) -> Option<CaretWord> {
    let end = words.partition_point(|word| word.start <= time);
    (0..end).rev().find_map(|index| {
        let word = &words[index];
        let playing =
            time < word.end && !cuts.iter().any(|cut| cut.start <= time && time < cut.end);
        (playing || has_uncut_audio(word.start, word.end.min(time), cuts)).then_some(CaretWord {
            index,
            after: !playing,
        })
    })
}

pub fn seek_word(words: &[Word], cuts: &[Cut], time: f64) -> Option<CaretWord> {
    let start = words.partition_point(|word| word.end <= time);
    (start..words.len())
        .find(|&index| {
            let word = &words[index];
            has_uncut_audio(word.start.max(time), word.end, cuts)
        })
        .map(|index| CaretWord {
            index,
            after: false,
        })
        .or_else(|| playback_word(words, cuts, time))
}

fn has_uncut_audio(mut start: f64, end: f64, cuts: &[Cut]) -> bool {
    while start < end {
        let Some(next) = cuts
            .iter()
            .filter(|cut| cut.start <= start && start < cut.end)
            .map(|cut| cut.end)
            .max_by(f64::total_cmp)
        else {
            return true;
        };
        start = next;
    }
    false
}

pub fn selection_cut(words: &[Word], range: Range<usize>) -> Option<Cut> {
    let selected = words.get(range)?;
    Some(Cut {
        start: selected.first()?.start,
        end: selected.last()?.end,
    })
}

pub fn selection_text(words: &[Word], range: Range<usize>, cuts: &[Cut]) -> String {
    let mut last = None;
    let mut text = String::new();
    for word in words[range].iter().filter(|word| !is_removed(word, cuts)) {
        if let Some(paragraph) = last {
            text.push(if paragraph == word.paragraph {
                ' '
            } else {
                '\n'
            });
        }
        text.push_str(&word.text);
        last = Some(word.paragraph);
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;
    use eframe::egui;

    #[test]
    fn partially_cut_words_follow_only_their_remaining_audio() {
        let words = [Word {
            text: "word".into(),
            start: 1.0,
            end: 4.0,
            paragraph: 0,
        }];
        let cuts = [
            Cut {
                start: 2.5,
                end: 3.0,
            },
            Cut {
                start: 2.0,
                end: 2.5,
            },
        ];
        let word = CaretWord {
            index: 0,
            after: false,
        };
        let after = CaretWord {
            after: true,
            ..word
        };
        assert_eq!(playback_word(&words, &cuts, 1.0), Some(word));
        assert_eq!(playback_word(&words, &cuts, 2.5), Some(after));
        assert_eq!(seek_word(&words, &cuts, 2.5), Some(word));
        assert_eq!(playback_word(&words, &cuts, 3.0), Some(word));
        assert_eq!(playback_word(&words, &cuts, 4.0), Some(after));

        let cuts = [
            Cut {
                start: 2.5,
                end: 4.0,
            },
            Cut {
                start: 1.0,
                end: 2.5,
            },
        ];
        assert_eq!(playback_word(&words, &cuts, 4.0), None);
        assert_eq!(seek_word(&words, &cuts, 1.0), None);
    }

    #[test]
    fn playback_and_seeking_resolve_uncut_word_edges() {
        let words: Vec<_> = (0..3)
            .map(|i| Word {
                text: i.to_string(),
                start: i as f64 + 0.25,
                end: i as f64 + 0.75,
                paragraph: 0,
            })
            .collect();
        let cuts = [Cut {
            start: 1.25,
            end: 1.75,
        }];
        let first = CaretWord {
            index: 0,
            after: false,
        };
        let last = CaretWord {
            index: 2,
            after: false,
        };
        assert_eq!(playback_word(&words, &cuts, 0.0), None);
        assert_eq!(seek_word(&words, &cuts, 0.0), Some(first));
        assert_eq!(playback_word(&words, &cuts, 0.5), Some(first));
        assert_eq!(
            playback_word(&words, &cuts, 1.5),
            Some(CaretWord {
                after: true,
                ..first
            })
        );
        assert_eq!(seek_word(&words, &cuts, 1.5), Some(last));
        assert_eq!(playback_word(&words, &cuts, 2.25), Some(last));
        assert_eq!(
            seek_word(&words, &cuts, 3.0),
            Some(CaretWord {
                after: true,
                ..last
            })
        );
        assert_eq!(seek_word(&[], &cuts, 0.0), None);
    }

    #[test]
    fn following_preserves_selection_and_updates_affinity_without_moving_boundary() {
        let mut cursor = Cursor::default();
        cursor.place(1, false);
        let target = CaretWord {
            index: 0,
            after: true,
        };
        assert!(cursor.follow(target, 3));
        assert_eq!(cursor.caret, 1);
        assert_eq!(cursor.target(3), Some(target));
        assert!(!cursor.follow(target, 3));

        cursor.place(3, true);
        assert!(!cursor.follow(target, 3));
        assert_eq!(cursor.selection(), Some(1..3));
        assert_eq!(cursor.caret, 3);
    }

    #[test]
    fn caret_placement_reports_only_position_or_selection_changes() {
        let mut cursor = Cursor::default();
        assert!(cursor.place_with_affinity(0, false, false));
        assert!(!cursor.place_with_affinity(0, true, false));
        assert!(cursor.place_with_affinity(3, true, false));
        assert!(!cursor.place_with_affinity(3, true, false));
        assert!(cursor.place_with_affinity(3, false, false));
        assert!(!cursor.place_with_affinity(3, false, false));
    }

    #[test]
    fn first_extended_placement_does_not_select_from_word_zero() {
        let mut cursor = Cursor::default();
        cursor.place_with_affinity(5, true, true);
        assert_eq!(cursor.caret, 5);
        assert_eq!(cursor.selection(), None);
        cursor.place(3, true);
        assert_eq!(cursor.selection(), Some(3..5));
    }

    #[test]
    fn trailing_boundary_renders_on_previous_word_without_changing_selection() {
        let mut cursor = Cursor::default();
        cursor.place(1, false);
        cursor.place_with_affinity(2, true, true);
        assert_eq!(
            cursor.target(4),
            Some(CaretWord {
                index: 1,
                after: true
            })
        );
        assert_eq!(cursor.selection(), Some(1..2));
        cursor.place(2, true);
        assert_eq!(
            cursor.target(4),
            Some(CaretWord {
                index: 2,
                after: false
            })
        );
        assert_eq!(cursor.selection(), Some(1..2));
    }

    #[test]
    fn navigation_resolves_the_word_on_either_side_of_wrapped_rows() {
        let words: Vec<_> = (0..6)
            .map(|i| Word {
                text: i.to_string(),
                start: i as f64,
                end: i as f64 + 0.5,
                paragraph: 0,
            })
            .collect();
        let rects: Vec<_> = (0..words.len())
            .map(|i| {
                let (x, y) = ((i % 2) as f32 * 24.0, (i / 2) as f32 * 20.0);
                (
                    i,
                    Rect::from_min_size(egui::pos2(x, y), egui::vec2(20.0, 12.0)),
                )
            })
            .collect();
        let mut cursor = Cursor::default();
        cursor.place(0, false);
        for (key, extend, jump, index, after) in [
            (Key::End, false, false, 1, true),
            (Key::ArrowDown, false, false, 3, true),
            (Key::ArrowUp, false, false, 1, true),
            (Key::ArrowRight, false, false, 2, false),
            (Key::ArrowLeft, false, false, 1, false),
            (Key::ArrowRight, true, false, 2, false),
            (Key::ArrowLeft, false, false, 1, false),
            (Key::ArrowRight, false, true, 2, false),
            (Key::End, false, true, 5, true),
        ] {
            assert!(cursor.navigate(key, extend, jump, &words, &[], &rects));
            assert_eq!(
                cursor.target(words.len()),
                Some(CaretWord { index, after }),
                "{key:?}"
            );
        }
        assert!(cursor.selection().is_none());
        assert!(!cursor.navigate(Key::ArrowRight, false, false, &words, &[], &rects));
        assert!(!cursor.navigate(Key::ArrowDown, false, false, &words, &[], &rects));

        let cuts = [Cut {
            start: 2.0,
            end: 2.5,
        }];
        cursor.place(0, false);
        cursor.navigate(Key::End, false, false, &words, &cuts, &rects);
        cursor.navigate(Key::ArrowRight, false, false, &words, &cuts, &rects);
        assert_eq!(
            cursor.target(words.len()),
            Some(CaretWord {
                index: 3,
                after: false
            })
        );
        cursor.place(1, false);
        cursor.navigate(Key::ArrowRight, false, false, &words, &cuts, &rects);
        let target = cursor.target(words.len()).unwrap();
        assert_eq!(target.index, 3);
        assert!(!is_cut(&words[target.index], &cuts));
    }

    #[test]
    fn shift_right_from_a_trailing_caret_selects_the_next_word() {
        let words: Vec<_> = (0..4)
            .map(|i| Word {
                text: i.to_string(),
                start: i as f64,
                end: i as f64 + 0.5,
                paragraph: 0,
            })
            .collect();
        let mut cursor = Cursor::default();
        cursor.place_with_affinity(1, false, true);
        assert!(cursor.navigate(Key::ArrowRight, true, false, &words, &[], &[]));
        assert_eq!(cursor.selection(), Some(1..2));
        assert_eq!(
            cursor.target(words.len()),
            Some(CaretWord {
                index: 1,
                after: true
            })
        );
        assert!(cursor.navigate(Key::ArrowRight, true, true, &words, &[], &[]));
        assert_eq!(cursor.selection(), Some(1..3));
        assert_eq!(
            cursor.target(words.len()),
            Some(CaretWord {
                index: 2,
                after: true
            })
        );
    }

    #[test]
    fn shift_right_stops_at_the_backward_anchor_before_selecting_past_it() {
        let words: Vec<_> = (0..5)
            .map(|i| Word {
                text: i.to_string(),
                start: i as f64,
                end: i as f64 + 0.5,
                paragraph: 0,
            })
            .collect();
        let cuts = [
            Cut {
                start: 1.0,
                end: 1.5,
            },
            Cut {
                start: 2.0,
                end: 2.5,
            },
        ];
        let mut cursor = Cursor::default();
        for cuts in [&[][..], &cuts[..]] {
            cursor.place(3, false);
            cursor.place_with_affinity(1, true, true);
            assert_eq!(cursor.selection(), Some(1..3));
            if cuts.is_empty() {
                assert!(cursor.navigate(Key::ArrowRight, true, false, &words, cuts, &[]));
                assert_eq!(cursor.selection(), Some(2..3));
            }
            assert!(cursor.navigate(Key::ArrowRight, true, false, &words, cuts, &[]));
            assert_eq!(cursor.caret, 3);
            assert_eq!(cursor.selection(), None);
            assert!(cursor.navigate(Key::ArrowRight, true, false, &words, cuts, &[]));
            assert_eq!(cursor.selection(), Some(3..4));
        }

        cursor.place_with_affinity(1, false, true);
        assert!(cursor.navigate(Key::ArrowRight, true, false, &words, &cuts, &[]));
        assert_eq!(cursor.selection(), Some(1..4));
        assert_eq!(
            cursor.target(words.len()),
            Some(CaretWord {
                index: 3,
                after: true
            })
        );
    }

    #[test]
    fn shift_right_to_a_wrapped_row_end_keeps_the_trailing_word() {
        let words: Vec<_> = (0..6)
            .map(|i| Word {
                text: i.to_string(),
                start: i as f64,
                end: i as f64 + 0.5,
                paragraph: 0,
            })
            .collect();
        let rects: Vec<_> = (0..words.len())
            .map(|i| {
                let (x, y) = ((i % 2) as f32 * 24.0, (i / 2) as f32 * 20.0);
                (
                    i,
                    Rect::from_min_size(egui::pos2(x, y), egui::vec2(20.0, 12.0)),
                )
            })
            .collect();
        let cuts = [Cut {
            start: 2.0,
            end: 2.5,
        }];
        let mut cursor = Cursor::default();
        cursor.place(2, false);
        assert!(cursor.navigate(Key::End, false, false, &words, &cuts, &rects));
        assert!(cursor.navigate(Key::ArrowUp, true, false, &words, &cuts, &rects));
        assert_eq!(cursor.selection(), Some(2..4));
        assert!(cursor.navigate(Key::ArrowRight, true, false, &words, &cuts, &rects));
        assert_eq!(cursor.selection(), None);
        assert_eq!(
            cursor.target(words.len()),
            Some(CaretWord {
                index: 3,
                after: true
            })
        );
    }

    #[test]
    fn reversed_selection_and_select_all_snap_to_word_times() {
        let words: Vec<_> = (0..3)
            .map(|i| Word {
                text: i.to_string(),
                start: i as f64 + 0.25,
                end: i as f64 + 0.75,
                paragraph: i / 2,
            })
            .collect();
        let mut cursor = Cursor::default();
        cursor.place(3, false);
        cursor.place(1, true);
        let range = cursor.selection().unwrap();
        let cut = selection_cut(&words, range.clone()).unwrap();
        assert_eq!((cut.start, cut.end), (1.25, 2.75));
        assert_eq!(selection_text(&words, range, &[]), "1\n2");
        assert_eq!(cursor.adjacent(&words, &[cut], false), None);
        cursor.select_all(words.len());
        assert_eq!(
            cursor.target(words.len()),
            Some(CaretWord {
                index: 2,
                after: true
            })
        );
        assert_eq!(cursor.target(0), None);
        let cut = selection_cut(&words, cursor.selection().unwrap()).unwrap();
        assert_eq!((cut.start, cut.end), (0.25, 2.75));
        cursor.place(2, false);
        assert!(cursor.selection().is_none());
        assert!(selection_cut(&words, 2..2).is_none());
    }

    #[test]
    fn hidden_words_resolve_to_the_next_visible_rect() {
        let rect = |x: f32| {
            Rect::from_min_size(eframe::egui::pos2(x, 0.0), eframe::egui::vec2(10.0, 10.0))
        };
        let rects = [(0, rect(0.0)), (3, rect(20.0))];
        assert_eq!(visible_rect(&rects, 0).map(|r| r.0), Some(0));
        assert_eq!(visible_rect(&rects, 1).map(|r| r.0), Some(3));
        assert_eq!(visible_rect(&rects, 5).map(|r| r.0), Some(3));
        assert!(visible_rect(&[], 0).is_none());
    }

    #[test]
    fn only_fully_cut_words_are_removed() {
        let word = Word {
            text: "word".into(),
            start: 1.0,
            end: 2.0,
            paragraph: 0,
        };
        let cut = |start, end| Cut { start, end };
        assert!(is_removed(&word, &[cut(0.5, 2.0)]));
        assert!(is_removed(&word, &[cut(1.5, 2.5), cut(1.0, 1.5)]));
        assert!(!is_removed(&word, &[cut(1.2, 1.4)]));
        assert!(!is_removed(&word, &[cut(1.0, 1.4), cut(1.5, 2.0)]));
        assert!(is_cut(&word, &[cut(1.2, 1.4)]));
        let words = [word];
        let partial = [cut(1.2, 1.4)];
        let mut cursor = Cursor::default();
        cursor.place(0, false);
        assert_eq!(cursor.adjacent(&words, &partial, false), Some(0));
        assert_eq!(selection_text(&words, 0..1, &partial), "word");
    }

    #[test]
    fn right_arrow_lands_past_removed_words() {
        let words: Vec<_> = (0..4)
            .map(|i| Word {
                text: format!("w{i}"),
                start: f64::from(i),
                end: f64::from(i) + 0.5,
                paragraph: 0,
            })
            .collect();
        let cuts = [Cut {
            start: 1.0,
            end: 2.5,
        }];
        let mut cursor = Cursor::default();
        cursor.place(0, false);
        cursor.navigate(Key::ArrowRight, false, false, &words, &cuts, &[]);
        assert_eq!(cursor.target(words.len()).map(|t| t.index), Some(3));
    }

    #[test]
    fn extending_from_a_cut_word_starts_at_the_visible_caret() {
        let words: Vec<_> = (0..4)
            .map(|i| Word {
                text: format!("w{i}"),
                start: f64::from(i),
                end: f64::from(i) + 0.5,
                paragraph: 0,
            })
            .collect();
        let cuts = [
            Cut {
                start: 1.0,
                end: 1.5,
            },
            Cut {
                start: 3.0,
                end: 3.5,
            },
        ];
        let mut cursor = Cursor::default();
        cursor.place(1, false);
        cursor.align_to_visible_word(&words, &cuts);
        assert_eq!(
            cursor.target(words.len()),
            Some(CaretWord {
                index: 2,
                after: false
            })
        );
        cursor.navigate(Key::ArrowRight, true, false, &words, &cuts, &[]);
        let cut = selection_cut(&words, cursor.selection().unwrap()).unwrap();
        assert_eq!((cut.start, cut.end), (2.0, 2.5));

        cursor.place(3, false);
        cursor.align_to_visible_word(&words, &cuts);
        assert_eq!(
            cursor.target(words.len()),
            Some(CaretWord {
                index: 2,
                after: true
            })
        );
    }
}
