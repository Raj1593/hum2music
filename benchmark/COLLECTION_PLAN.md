# Real humming collection plan

No real recordings exist yet. This plan extends the consent and annotation rules in [README.md](README.md). Collect everything by hand. Nothing in this project records or uploads audio automatically.

## Set

24 clips: 6 adult performers × 4 clips.

- **Voices:** two low, two middle, two high.
- **Devices:** at least three types, for example a phone, a laptop microphone and a USB microphone or headset.
- **Rooms:** about 18 clips in quiet rooms and 6 in ordinary rooms with background noise.
- **Material:** original or public-domain melodies.
- **Length:** mostly 8–20 s, with two or three clips of 30–60 s.

Each performer records one natural melody at a normal level and three assigned exercises. Rotate the exercises so that quiet humming, octave leaps, slides, vibrato and sustained notes each appear in at least four clips. Transpose exercises into each performer's comfortable range.

## Consent

Before recording, obtain signed written consent that states the purpose, who can access the audio, how long it is kept, who owns it, the licence and how to withdraw. Ask for separate permission before any use in model training or publication. Store signed records outside Git and use pseudonymous IDs in manifests. Exclude internet audio unless its licence explicitly permits this evaluation.

## Recording

Record uncompressed mono WAV at 44.1 or 48 kHz. Turn off automatic gain, noise suppression and echo cancellation where possible. Keep about one second of room tone at the start and avoid clipping. Note the device, room and style.

## Annotation

Annotate independently of this transcriber. Have a second annotator label about five clips and report their agreement. Note-level labels are enough. Glide and vibrato details are optional, and frame-level curves are not required.

For the v2 manifest described in [V2.md](V2.md), suggested labels are:

| Content | `category` | `subcategory` |
| --- | --- | --- |
| Natural melody | `timing` | `natural` |
| Quiet humming | `quiet` | `whole` |
| Octave leaps | `octave` | `mixed` |
| Slides | `slide` | `mixed` |
| Vibrato | `expression` | `vibrato` |
| Sustained notes | `expression` | `sustain` |
| 30–60 s clips | `long` | `phrases` |

## Use

Split by performer, for example four for development and two held out. Report real results separately from synthetic ones, per performer as well as overall.
