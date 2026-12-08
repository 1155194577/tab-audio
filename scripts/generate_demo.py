"""Build the sample WAV and word alignment with Ubuntu's Flite 2.x libraries."""

import ctypes as c
import json
from pathlib import Path
import tempfile
import wave

ROOT = Path(__file__).resolve().parents[1]
P = c.c_void_p
S = c.c_char_p
RATE = 16000
LINES = [
    ("Hi, I am Maya, and this is my first audio diary.", 0.07),
    ("Um, today I want to talk about a little project.", 1.15),
    ("I started, I started recording the sounds of my neighborhood.", 0.12),
    ("You know, the birds at sunrise, the old train, and the rain.", 1.03),
    ("Uh, it turns out there is a whole story in those tiny sounds.", 0.14),
    ("I wanted, I wanted to keep a record of what home feels like.", 0.13),
    ("And that is the part I do not want to forget.", 0.22),
]


def bind(lib, name, result, *args):
    fn = getattr(lib, name)
    fn.restype = result
    fn.argtypes = args
    return fn


def generate():
    flite = c.CDLL("libflite.so.1", mode=c.RTLD_GLOBAL)
    slt = c.CDLL("libflite_cmu_us_slt.so.1")
    bind(flite, "flite_init", c.c_int)()
    voice = bind(slt, "register_cmu_us_slt", P, S)(None)
    synth = bind(flite, "flite_synth_text", P, S, P)
    utt_wave = bind(flite, "utt_wave", P, P)
    save = bind(flite, "cst_wave_save_riff", c.c_int, P, S)
    relation = bind(flite, "utt_relation", P, P, S)
    head = bind(flite, "relation_head", P, P)
    next_item = bind(flite, "item_next", P, P)
    prev_item = bind(flite, "item_prev", P, P)
    as_item = bind(flite, "item_as", P, P, S)
    daughter = bind(flite, "item_daughter", P, P)
    last = bind(flite, "item_last_daughter", P, P)
    feat = bind(flite, "item_feat_float", c.c_float, P, S)
    free = bind(flite, "delete_utterance", None, P)

    words = []
    frames = bytearray()
    with tempfile.TemporaryDirectory() as directory:
        segment = Path(directory) / "segment.wav"
        for line_id, (line, gap) in enumerate(LINES):
            utterance = synth(line.encode(), voice)
            try:
                save(utt_wave(utterance), bytes(segment))
                with wave.open(str(segment), "rb") as wav:
                    assert (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) == (RATE, 1, 2)
                    data = wav.readframes(wav.getnframes())
                word = head(relation(utterance, b"Word"))
                offset = len(frames) / (2 * RATE)
                for text in line.split():
                    assert word, (line, text)
                    structure = as_item(word, b"SylStructure")
                    first = as_item(daughter(daughter(structure)), b"Segment")
                    final = as_item(last(last(structure)), b"Segment")
                    prev = prev_item(first)
                    start = feat(prev, b"end") if prev else 0
                    end = feat(final, b"end")
                    words.append(dict(text=text, start=round(offset + start, 4),
                                      end=round(offset + end, 4), paragraph=line_id // 2))
                    word = next_item(word)
                assert not word, line
                frames.extend(data)
                frames.extend(bytes(2 * round(RATE * gap)))
            finally:
                free(utterance)
    with wave.open(str(ROOT / "samples/demo.wav"), "wb") as wav:
        wav.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
        wav.writeframes(frames)
    (ROOT / "samples/demo.json").write_text(json.dumps(words, indent=2) + "\n")


if __name__ == "__main__":
    generate()
