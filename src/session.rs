use crate::edit::Cut;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Decision {
    Pending,
    Accepted,
    Skipped,
}

enum Undo {
    Decision(usize),
    Manual(Cut),
}

pub struct Session {
    pub decisions: Vec<Decision>,
    pub focus: Option<usize>,
    pub manual: Vec<Cut>,
    history: Vec<Undo>,
}

impl Session {
    pub fn new(count: usize) -> Self {
        Self {
            decisions: vec![Decision::Pending; count],
            focus: (count > 0).then_some(0),
            manual: Vec::new(),
            history: Vec::new(),
        }
    }

    pub fn decide(&mut self, decision: Decision) -> Option<usize> {
        let i = self.focus?;
        self.decisions[i] = decision;
        self.history.push(Undo::Decision(i));
        let next = self.pending_from(i).next();
        self.focus = next;
        Some(i)
    }

    pub fn pending_from(&self, index: usize) -> impl Iterator<Item = usize> + '_ {
        (index..self.decisions.len())
            .chain(0..index)
            .filter(|&i| self.decisions[i] == Decision::Pending)
    }

    pub fn previous(&mut self) {
        if let Some(i) = self.focus {
            self.focus = (0..i)
                .rev()
                .chain((i..self.decisions.len()).rev())
                .find(|&j| self.decisions[j] == Decision::Pending);
        }
    }

    pub fn add_manual(&mut self, cut: Cut) {
        self.manual.push(cut);
        self.history.push(Undo::Manual(cut));
    }

    pub fn undo(&mut self) -> Option<Cut> {
        match self.history.pop()? {
            Undo::Decision(i) => {
                self.decisions[i] = Decision::Pending;
                self.focus = Some(i);
                None
            }
            Undo::Manual(cut) => {
                self.manual.pop();
                Some(cut)
            }
        }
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
        s.previous();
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
}
