use crate::edit::{Cut, Word};
use std::ops::Range;

#[derive(Default)]
pub struct Cursor {
    pub caret: usize,
    anchor: Option<usize>,
    pub active: bool,
    trailing: bool,
    pub column: Option<f32>,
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

    pub fn display_word(&self, len: usize) -> Option<usize> {
        (self.active && len > 0).then(|| self.boundary_word(len))
    }

    pub fn boundary_word(&self, len: usize) -> usize {
        self.caret
            .saturating_sub(usize::from(self.trailing))
            .min(len.saturating_sub(1))
    }

    pub fn adjacent(&self, words: &[Word], cuts: &[Cut], backward: bool) -> Option<usize> {
        let available = |&i: &usize| !is_cut(&words[i], cuts);
        if backward {
            (0..self.caret).rev().find(available)
        } else {
            (self.caret..words.len()).find(available)
        }
    }
}

pub fn is_cut(word: &Word, cuts: &[Cut]) -> bool {
    cuts.iter().any(|cut| {
        cut.overlaps(Cut {
            start: word.start,
            end: word.end,
        })
    })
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
    for word in words[range].iter().filter(|word| !is_cut(word, cuts)) {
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
        assert_eq!(cursor.display_word(4), Some(1));
        assert_eq!(cursor.selection(), Some(1..2));
        cursor.place(2, true);
        assert_eq!(cursor.display_word(4), Some(2));
        assert_eq!(cursor.selection(), Some(1..2));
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
        assert_eq!(cursor.display_word(words.len()), Some(2));
        assert_eq!(cursor.display_word(0), None);
        let cut = selection_cut(&words, cursor.selection().unwrap()).unwrap();
        assert_eq!((cut.start, cut.end), (0.25, 2.75));
        cursor.place(2, false);
        assert!(cursor.selection().is_none());
        assert!(selection_cut(&words, 2..2).is_none());
    }
}
