use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Word {
    pub text: String,
    pub start: f64,
    pub end: f64,
    #[serde(default)]
    pub paragraph: usize,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
pub struct Cut {
    pub start: f64,
    pub end: f64,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Filler,
    Pause,
    Breath,
    Retake,
    Agent,
}

impl Kind {
    pub fn label(self) -> &'static str {
        match self {
            Self::Filler => "Filler word",
            Self::Pause => "Long pause",
            Self::Breath => "Possible breath",
            Self::Retake => "Retake",
            Self::Agent => "Agent edit",
        }
    }

    pub fn description(self) -> &'static str {
        match self {
            Self::Filler => "Remove a hesitation without touching the surrounding words.",
            Self::Pause => "Tighten the gap while keeping a natural beat.",
            Self::Retake => "Drop the first attempt and keep the clean restart.",
            Self::Breath => "Trim low-level noise between spoken words.",
            Self::Agent => "Review the proposed cut.",
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
pub struct Suggestion {
    pub kind: Kind,
    pub cut: Cut,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub takes: Option<[Cut; 2]>,
}

impl Cut {
    pub fn overlaps(self, other: Self) -> bool {
        self.start < other.end && other.start < self.end
    }

    pub fn duration(self) -> f64 {
        self.end - self.start
    }
}

pub fn validate(words: &[Word], duration: f64) -> Result<(), &'static str> {
    let mut end = 0.0;
    for word in words {
        if word.text.trim().is_empty()
            || !word.start.is_finite()
            || !word.end.is_finite()
            || word.start < end
            || word.end <= word.start
            || word.end > duration
        {
            return Err(
                "Transcript timestamps must be ordered, non-overlapping and inside the WAV.",
            );
        }
        end = word.end;
    }
    Ok(())
}

pub fn suggestions(words: &[Word], breath_in: impl Fn(Cut) -> Option<Cut>) -> Vec<Suggestion> {
    let tokens: Vec<_> = words
        .iter()
        .map(|w| {
            w.text
                .trim_matches(|c: char| !c.is_alphanumeric())
                .to_lowercase()
        })
        .collect();
    let mut output = Vec::new();
    let mut i = 0;
    while i < words.len() {
        let retake = (2..=5).rev().find(|&n| {
            i + 2 * n <= words.len()
                && tokens[i..i + n] == tokens[i + n..i + 2 * n]
                && words[i].paragraph == words[i + 2 * n - 1].paragraph
                && (words[i + n].start - words[i + n - 1].end) <= 1.5
        });
        let filler = match tokens[i].as_str() {
            "um" | "uh" | "erm" | "er" | "hmm" => 1,
            "you"
                if tokens.get(i + 1).is_some_and(|s| s == "know")
                    && (i == 0 || ends_sentence(&words[i - 1].text))
                    && words[i + 1].text.ends_with(',') =>
            {
                2
            }
            "like"
                if words[i].text.ends_with(',')
                    && (i == 0
                        || ends_sentence(&words[i - 1].text)
                        || words[i - 1].text.ends_with(',')) =>
            {
                1
            }
            _ => 0,
        };
        let (kind, count) = retake.map_or((Kind::Filler, filler), |n| (Kind::Retake, n));
        if count > 0 {
            let end = if kind == Kind::Retake {
                words[i + count].start
            } else {
                words[i + count - 1].end
            };
            output.push(Suggestion {
                kind,
                takes: retake.map(|n| {
                    [i, i + n].map(|start| Cut {
                        start: words[start].start,
                        end: words[start + n - 1].end,
                    })
                }),
                cut: Cut {
                    start: words[i].start,
                    end,
                },
            });
            i += count;
        } else {
            i += 1;
        }
        if let Some(next) = words.get(i) {
            let gap = Cut {
                start: words[i - 1].end,
                end: next.start,
            };
            if !output.last().is_some_and(|s| s.cut.overlaps(gap)) {
                if gap.duration() > 0.6 {
                    output.push(Suggestion {
                        kind: Kind::Pause,
                        takes: None,
                        cut: Cut {
                            start: gap.start + 0.125,
                            end: gap.end - 0.125,
                        },
                    });
                } else if gap.duration() >= 0.2
                    && let Some(cut) = breath_in(gap)
                {
                    output.push(Suggestion {
                        kind: Kind::Breath,
                        takes: None,
                        cut,
                    });
                }
            }
        }
    }
    output
}

pub fn retake_suggestions(words: &[Word]) -> impl Iterator<Item = Suggestion> + use<> {
    suggestions(words, |_| None)
        .into_iter()
        .filter(|suggestion| suggestion.takes.is_some())
}

fn ends_sentence(text: &str) -> bool {
    text.ends_with(['.', '!', '?'])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retake_ranges_cover_the_words_of_each_attempt_not_the_gap() {
        let words = ["I", "started", "I", "started"]
            .into_iter()
            .enumerate()
            .map(|(i, text)| Word {
                text: text.into(),
                start: i as f64 * 0.5,
                end: i as f64 * 0.5 + 0.25,
                paragraph: 0,
            })
            .collect::<Vec<_>>();
        let retake = suggestions(&words, |_| None)[0];
        assert_eq!(
            retake.cut,
            Cut {
                start: 0.0,
                end: 1.0
            }
        );
        assert_eq!(
            retake.takes,
            Some([
                Cut {
                    start: 0.0,
                    end: 0.75
                },
                Cut {
                    start: 1.0,
                    end: 1.75
                },
            ])
        );
    }

    #[test]
    fn bundled_words_have_distinct_time_ordered_suggestions() {
        let words =
            serde_json::from_str::<Vec<Word>>(include_str!("../samples/demo.json")).unwrap();
        let audio = crate::audio::Audio::demo().unwrap();
        validate(&words, audio.duration()).unwrap();
        let edits = suggestions(&words, |_| None);
        assert_eq!(
            edits.iter().take(3).map(|s| s.kind).collect::<Vec<_>>(),
            [Kind::Filler, Kind::Pause, Kind::Retake]
        );
        assert_eq!(edits.iter().filter(|s| s.kind == Kind::Retake).count(), 2);
        assert!(edits.windows(2).all(|p| p[0].cut.end <= p[1].cut.start));
        let like = words.iter().find(|w| w.text == "like.").unwrap();
        assert!(!edits.iter().any(|s| s.cut.overlaps(Cut {
            start: like.start,
            end: like.end
        })));
    }
}
