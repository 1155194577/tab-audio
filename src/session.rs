use crate::edit::Cut;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Decision {
    Pending,
    Accepted,
    AcceptedDraft,
    Skipped,
}

#[derive(Clone, Copy)]
pub enum Change {
    Decision(usize, Decision),
    Manual(Cut),
    Typing(usize, Decision),
}

pub struct Session {
    pub decisions: Vec<Decision>,
    pub focus: Option<usize>,
    pub manual: Vec<Cut>,
    pub typing: Vec<Decision>,
    history: Vec<Change>,
    future: Vec<Change>,
}

impl Session {
    pub fn new(count: usize) -> Self {
        Self {
            decisions: vec![Decision::Pending; count],
            focus: (count > 0).then_some(0),
            manual: Vec::new(),
            typing: Vec::new(),
            history: Vec::new(),
            future: Vec::new(),
        }
    }

    pub fn decide(&mut self, decision: Decision) -> Option<usize> {
        let i = self.focus?;
        self.decisions[i] = decision;
        self.history.push(Change::Decision(i, decision));
        self.clear_redo();
        let next = self.pending_from(i).next();
        self.focus = next;
        Some(i)
    }

    pub fn pending_from(&self, index: usize) -> impl Iterator<Item = usize> + '_ {
        (index..self.decisions.len())
            .chain(0..index)
            .filter(|&i| self.decisions[i] == Decision::Pending)
    }

    pub fn previous_matching(&self, matches: impl Fn(usize) -> bool) -> Option<usize> {
        let i = self.focus?;
        (0..i)
            .rev()
            .chain((i..self.decisions.len()).rev())
            .find(|&j| self.decisions[j] == Decision::Pending && matches(j))
    }

    pub fn add_manual(&mut self, cut: Cut) {
        self.manual.push(cut);
        self.history.push(Change::Manual(cut));
        self.clear_redo();
    }

    pub fn decide_typing(&mut self, index: usize, decision: Decision) {
        if index == self.typing.len() {
            self.typing.push(decision);
        } else {
            self.typing[index] = decision;
        }
        self.history.push(Change::Typing(index, decision));
        self.clear_redo();
    }

    #[cfg(test)]
    pub fn undo(&mut self) -> bool {
        self.undo_change().is_some()
    }

    pub fn undo_change(&mut self) -> Option<Change> {
        let change = self.history.pop()?;
        match change {
            Change::Decision(i, _) => {
                self.decisions[i] = Decision::Pending;
                self.focus = Some(i);
            }
            Change::Manual(_) => {
                self.manual.pop();
            }
            Change::Typing(index, _) => self.typing[index] = Decision::Pending,
        }
        self.future.push(change);
        Some(change)
    }

    pub fn redo(&mut self) -> Option<Change> {
        let change = self.future.pop()?;
        match change {
            Change::Decision(i, decision) => {
                self.decisions[i] = decision;
                let next = self.pending_from(i).next();
                self.focus = next;
            }
            Change::Manual(cut) => self.manual.push(cut),
            Change::Typing(index, decision) => self.typing[index] = decision,
        }
        self.history.push(change);
        Some(change)
    }

    pub fn clear_redo(&mut self) {
        self.future.clear();
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub fn can_redo_decision(&self, index: usize) -> bool {
        self.future
            .iter()
            .any(|change| matches!(change, Change::Decision(i, _) if *i == index))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn review_wraps_back_and_undo_restores_original_focus() {
        let mut s = Session::new(4);
        assert_eq!(s.decide(Decision::Accepted), Some(0));
        assert_eq!(s.decide(Decision::Accepted), Some(1));
        s.focus = s.previous_matching(|_| true);
        assert_eq!(s.focus, Some(3));
        assert_eq!(s.decide(Decision::Skipped), Some(3));
        assert_eq!(s.focus, Some(2));
        s.undo();
        assert_eq!(s.focus, Some(3));
        assert_eq!(
            s.decisions,
            [
                Decision::Accepted,
                Decision::Accepted,
                Decision::Pending,
                Decision::Pending
            ]
        );
    }

    #[test]
    fn redo_replays_manual_and_review_changes_until_a_new_edit() {
        let mut s = Session::new(2);
        s.decide(Decision::Skipped);
        let cut = Cut {
            start: 1.0,
            end: 2.0,
        };
        s.add_manual(cut);
        assert!(s.undo());
        assert!(s.undo());
        assert!(matches!(
            s.redo(),
            Some(Change::Decision(0, Decision::Skipped))
        ));
        assert_eq!(s.decisions[0], Decision::Skipped);
        assert!(matches!(s.redo(), Some(Change::Manual(_))));
        assert_eq!(s.manual[0].start, cut.start);
        assert!(s.undo());
        s.decide(Decision::Accepted);
        assert!(s.redo().is_none());
        assert!(s.manual.is_empty());
    }
}
