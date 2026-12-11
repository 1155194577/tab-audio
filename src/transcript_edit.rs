use crate::{
    audio::{Audio, Frame, Plan},
    edit::{Cut, Word},
    transcript,
};
use serde::Deserialize;
use std::ops::Range;

#[derive(Deserialize)]
#[serde(untagged)]
pub enum Part {
    Word { text: String, source: Option<usize> },
    Break { newline: bool },
}

pub struct Arrangement {
    pub audio: Audio,
    pub words: Vec<Word>,
    #[cfg(test)]
    pub pending: Vec<bool>,
    #[cfg(test)]
    pub sources: Vec<Option<usize>>,
    #[cfg(test)]
    pub deleted: usize,
    pub cut_count: usize,
}

pub fn arrange(
    audio: &Audio,
    words: &[Word],
    cuts: &[Cut],
    pending_source: &[bool],
    parts: Vec<Part>,
) -> Result<Arrangement, &'static str> {
    let plan = Plan::build(audio, cuts, &[]);
    let mut visible = vec![None; words.len()];
    let mut count = 0;
    for (index, word) in words.iter().enumerate() {
        if !transcript::is_removed(word, cuts) {
            visible[index] = Some(count);
            count += 1;
        }
    }
    let mut kept = vec![false; count];
    let mut frames = Vec::new();
    let mut arranged_words = Vec::new();
    #[cfg(test)]
    let mut pending = Vec::new();
    #[cfg(test)]
    let mut sources = Vec::new();
    let mut paragraph = 0;
    let mut breaks = 0;
    let mut previous: Option<(usize, usize)> = None;
    let pause = (audio.rate as usize * 2) / 5;
    let infill = audio.rate as usize / 4;
    let limit = audio.frames.len().max(audio.rate as usize * 60) + audio.rate as usize * 60;

    let append = |frames: &mut Vec<Frame>, start: usize, end: usize| -> Result<(), &'static str> {
        reserve(frames, end.saturating_sub(start), limit)?;
        let mut start = start;
        while start < end {
            start = plan.skip(start as f64) as usize;
            if start < end {
                frames.push(plan.sample(audio, start));
                start += 1;
            }
        }
        Ok(())
    };
    for part in parts {
        let Part::Word { text, source } = part else {
            if matches!(part, Part::Break { newline: true }) {
                breaks += 1;
            }
            continue;
        };
        let original = source
            .map(|index| {
                visible
                    .get(index)
                    .copied()
                    .flatten()
                    .map(|order| (index, order))
                    .ok_or("Transcript edit refers to an unavailable word.")
            })
            .transpose()?;
        paragraph += breaks;
        let gap = match (previous, original) {
            (Some((before, a)), Some((after, b)))
                if a + 1 == b
                    && breaks >= usize::from(words[before].paragraph != words[after].paragraph) =>
            {
                let added_breaks =
                    breaks - usize::from(words[before].paragraph != words[after].paragraph);
                Some((
                    audio.at(words[before].end),
                    audio.at(words[after].start),
                    added_breaks,
                ))
            }
            (None, Some((index, 0))) if arranged_words.is_empty() && breaks == 0 => {
                Some((0, audio.at(words[index].start), 0))
            }
            _ => None,
        };
        if let Some((start, end, added_breaks)) = gap {
            let before = frames.len();
            append(&mut frames, start, end)?;
            let padding = (pause * added_breaks).saturating_sub(frames.len() - before);
            silence(&mut frames, padding, limit)?;
        } else {
            silence(&mut frames, pause * breaks, limit)?;
        }
        breaks = 0;
        let start = frames.len();
        let needs_infill =
            original.is_none_or(|(index, _)| pending_source.get(index) == Some(&true));
        if let Some((_, order)) = original {
            kept[order] = true;
        }
        if needs_infill {
            silence(&mut frames, infill.max(1), limit)?;
        } else if let Some((index, _)) = original {
            let word = &words[index];
            append(&mut frames, audio.at(word.start), audio.at(word.end))?;
        }
        #[cfg(test)]
        {
            pending.push(needs_infill);
            sources.push(source);
        }
        arranged_words.push(Word {
            text,
            start: audio.time(start),
            end: audio.time(frames.len()),
            paragraph,
        });
        previous = original;
    }
    if let Some((index, order)) = previous
        && order + 1 == count
        && breaks == 0
    {
        append(&mut frames, audio.at(words[index].end), audio.frames.len())?;
    }
    silence(&mut frames, pause * breaks, limit)?;

    let deleted = kept.into_iter().filter(|keep| !keep).count();
    Ok(Arrangement {
        audio: Audio {
            frames,
            rate: audio.rate,
            channels: audio.channels,
        },
        words: arranged_words,
        #[cfg(test)]
        pending,
        #[cfg(test)]
        sources,
        #[cfg(test)]
        deleted,
        cut_count: cuts.len() + deleted,
    })
}

pub fn selected_source_scope(
    sources: &[Option<usize>],
    selection: Range<usize>,
) -> Result<Range<usize>, &'static str> {
    let mut selected: Vec<_> = sources[selection].iter().flatten().copied().collect();
    selected.sort_unstable();
    selected.dedup();
    let Some(&first) = selected.first() else {
        return Err("Select at least one original transcript word for the agent.");
    };
    let last = *selected.last().unwrap();
    if last - first + 1 != selected.len() {
        return Err("Select a continuous range of original transcript words for the agent.");
    }
    Ok(first..last + 1)
}

fn reserve(frames: &mut Vec<Frame>, count: usize, limit: usize) -> Result<(), &'static str> {
    if count > limit.saturating_sub(frames.len()) {
        return Err("This edit would make the audio preview too long.");
    }
    frames
        .try_reserve(count)
        .map_err(|_| "Not enough memory to render this transcript.")
}

fn silence(frames: &mut Vec<Frame>, count: usize, limit: usize) -> Result<(), &'static str> {
    reserve(frames, count, limit)?;
    frames.resize(frames.len() + count, [0.0; 2]);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn word(text: &str, source: Option<usize>) -> Part {
        Part::Word {
            text: text.into(),
            source,
        }
    }

    #[test]
    fn adding_a_line_break_does_not_shorten_an_existing_gap() {
        for (gap, expected) in [(10, 40), (75, 75)] {
            let audio = Audio::mono(vec![1.; gap + 20], 100);
            let words = [
                Word {
                    text: "one".into(),
                    start: 0.,
                    end: 0.1,
                    paragraph: 0,
                },
                Word {
                    text: "two".into(),
                    start: audio.time(10 + gap),
                    end: audio.time(20 + gap),
                    paragraph: 0,
                },
            ];
            let rendered = arrange(
                &audio,
                &words,
                &[],
                &[],
                vec![
                    word("one", Some(0)),
                    Part::Break { newline: true },
                    word("two", Some(1)),
                ],
            )
            .unwrap();
            assert_eq!(rendered.words[1].start, audio.time(10 + expected));
            assert_eq!(rendered.audio.frames[10..10 + gap], [[1.; 2]].repeat(gap));
        }
    }

    #[test]
    fn counts_an_accepted_cut_in_arranged_audio_without_counting_its_words_twice() {
        let audio = Audio::mono(vec![1.; 40], 100);
        let words = ["one", "two", "three", "four"].map(str::to_owned);
        let words: Vec<_> = words
            .into_iter()
            .enumerate()
            .map(|(i, text)| Word {
                text,
                start: audio.time(i * 10),
                end: audio.time((i + 1) * 10),
                paragraph: 0,
            })
            .collect();
        let rendered = arrange(
            &audio,
            &words,
            &[Cut {
                start: 0.1,
                end: 0.3,
            }],
            &[],
            vec![
                word("one", Some(0)),
                Part::Break { newline: true },
                word("four", Some(3)),
            ],
        )
        .unwrap();
        assert_eq!(rendered.deleted, 0);
        assert_eq!(rendered.cut_count, 1);
    }

    #[test]
    fn renders_moves_deletions_repeated_clips_line_breaks_and_pending_words() {
        let audio = Audio::mono(
            [1.; 10]
                .into_iter()
                .chain([2.; 10])
                .chain([3.; 10])
                .collect(),
            100,
        );
        let words = ["one", "two", "three"]
            .into_iter()
            .enumerate()
            .map(|(index, text)| Word {
                text: text.into(),
                start: audio.time(index * 10),
                end: audio.time((index + 1) * 10),
                paragraph: 0,
            })
            .collect::<Vec<_>>();
        let rendered = arrange(
            &audio,
            &words,
            &[],
            &[],
            vec![
                word("three", Some(2)),
                Part::Break { newline: true },
                word("one", Some(0)),
                word("new", None),
                word("three!", Some(2)),
            ],
        )
        .unwrap();
        assert_eq!(rendered.deleted, 1);
        assert_eq!(rendered.cut_count, 1);
        assert_eq!(rendered.pending, [false, false, true, false]);
        assert_eq!(rendered.sources, [Some(2), Some(0), None, Some(2)]);
        assert_eq!(selected_source_scope(&rendered.sources, 0..1), Ok(2..3));
        assert!(selected_source_scope(&rendered.sources, 0..2).is_err());
        assert!(selected_source_scope(&rendered.sources, 2..3).is_err());
        assert_eq!(
            rendered
                .words
                .iter()
                .map(|w| w.paragraph)
                .collect::<Vec<_>>(),
            [0, 1, 1, 1]
        );
        assert_eq!(rendered.words[1].start, 0.50);
        assert_eq!(rendered.words[2].end, 0.85);
        assert_eq!(
            rendered.audio.frames,
            [[3.; 2]; 10]
                .into_iter()
                .chain([[0.; 2]; 40])
                .chain([[1.; 2]; 10])
                .chain([[0.; 2]; 25])
                .chain([[3.; 2]; 10])
                .collect::<Vec<_>>()
        );
    }
}
