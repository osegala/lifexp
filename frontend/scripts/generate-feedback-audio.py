"""Original Evrenthia synthesis, CC0-1.0. Python standard library only; no samples."""
from pathlib import Path
import array
import math
import sys
import wave

RATE = 22050
OUT = Path(__file__).resolve().parents[1] / "assets" / "audio"
OUT.mkdir(parents=True, exist_ok=True)


def write(name, seconds, sample):
    values = array.array("h", (round(max(-1, min(1, sample(i / RATE))) * 32767)
                               for i in range(round(seconds * RATE))))
    if sys.byteorder != "little":
        values.byteswap()
    with wave.open(str(OUT / f"{name}.wav"), "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(RATE)
        wav.writeframes(values.tobytes())


def bell(t, frequency, duration):
    if not 0 <= t < duration:
        return 0
    envelope = min(1, t / .018) * math.exp(-5 * t / duration) * min(1, (duration - t) / .07)
    return envelope * (math.sin(math.tau * frequency * t)
                       + .18 * math.sin(math.tau * 2 * frequency * t))


# A quiet modal harp/drone phrase. Frequencies complete whole cycles over 32s;
# periodic envelopes and wrapped note tails make the loop boundary continuous.
def ambient(t):
    notes = [(0, 220), (4, 261.625), (8, 293.65625), (12, 329.625),
             (16, 293.65625), (20, 261.625), (24, 196), (28, 220)]
    harp = sum(bell((t - start) % 32, hz, 10) for start, hz in notes)
    drone = sum(math.sin(math.tau * hz * t) for hz in [110, 165, 220]) / 3
    return .11 * harp + .035 * drone * (.85 + .15 * math.cos(math.tau * t / 32))


write("wayfarer", 32, ambient)


def quest_clear(t):
    # Original modal harp ascent, airy fifth and a quiet, short coin-like sparkle.
    # Pure synthesis: no external samples, referenced melodies or game audio.
    notes = [(0, 293.66), (.09, 440), (.19, 587.33), (.32, 659.25), (.46, 880)]
    harp = .13 * sum(bell(t - start, hz, .65) for start, hz in notes)
    air = .018 * math.sin(math.tau * 146.83 * t) * math.sin(math.pi * min(1, t / 1.15)) ** 2
    coin = .035 * (bell(t - .56, 1174.66, .24) + .35 * bell(t - .61, 1760, .20))
    return harp + air + coin


write("complete", 1.15, quest_clear)
for name, notes in {
    "reward": [(0, 783.99), (.10, 1046.5)],
    "achievement": [(0, 523.25), (.12, 659.25), (.24, 783.99), (.36, 1046.5)],
    "level": [(0, 392), (.14, 523.25), (.28, 659.25), (.42, 783.99)],
    "purchase": [(0, 659.25), (.13, 523.25)],
    "equip": [(0, 440), (.09, 587.33)],
}.items():
    duration = notes[-1][0] + .55
    write(name, duration, lambda t, notes=notes: .22 * sum(bell(t - start, hz, .55) for start, hz in notes))
