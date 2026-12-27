"""Matching for "Okay Jarvis" and "Jarvis over" in short Whisper transcripts."""
import re

PROMPT = "Okay Jarvis. Jarvis over."
_NAME = r"(?:d?[jyg]|d?sch|t?sch|ch|sh|d)[aeouäi]+h?r?[vwf][aeiuo]+[sz]+e?"
_START = re.compile(rf"^\W*(?:\w+\W+){{0,2}}?(?!ask|like|think|thank|back|check)\w*[kcg]\w{{0,3}}\W*{_NAME}\b", re.I)
_STOP = re.compile(rf"\b{_NAME}\W+[oauöäü]\w{{2,4}}(?:[.!?]|\W*$)", re.I)
# What "Okay Jarvis" may look like when Whisper hasn't been told to expect it.
_LOOSE_START = re.compile(r"^\W*(?:\w+\W+){0,2}?\w*(?:[kc]\w{0,3}|q\w{1,3})\W*[jydgtc]\w*\W*\w{0,4}[sz]", re.I)


def is_start(prompted):
    return bool(_START.search(prompted))


def is_stop(prompted):
    return bool(_STOP.search(prompted))


def sounds_like_start(plain):
    # Said on its own, the phrase is short; a longer sentence has to resemble it.
    return len(plain.split()) <= 4 or bool(_LOOSE_START.search(plain))
