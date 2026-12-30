from app.schemas import InstrumentRead

# Catalog only. Phase 1 does not synthesize or convert audio.
INSTRUMENT_LIBRARY: list[InstrumentRead] = [
    InstrumentRead(
        id="grand-piano",
        name="Grand Piano",
        family="Keys",
        description="Sampled Yamaha C5 grand piano with four velocity layers and sustain pedal support in the engine.",
        synthesis="Multi-sampled piano (browser)",
    ),
    InstrumentRead(
        id="electric-piano",
        name="Electric Piano",
        family="Keys",
        description="Rhodes-style electric piano.",
        synthesis="Oscillator preview",
    ),
    InstrumentRead(
        id="nylon-guitar",
        name="Nylon Guitar",
        family="Guitar",
        description="Classical nylon-string guitar.",
        synthesis="Oscillator preview",
    ),
    InstrumentRead(
        id="finger-bass",
        name="Fingered Bass",
        family="Bass",
        description="Electric finger bass.",
        synthesis="Oscillator preview",
    ),
    InstrumentRead(
        id="string-ensemble",
        name="String Ensemble",
        family="Strings",
        description="Orchestral string section.",
        synthesis="Oscillator preview",
    ),
    InstrumentRead(
        id="tenor-sax",
        name="Tenor Sax",
        family="Winds",
        description="Tenor saxophone.",
        synthesis="Oscillator preview",
    ),
    InstrumentRead(
        id="drum-kit",
        name="Drum Kit",
        family="Percussion",
        description="Standard GM drum kit on MIDI channel 10.",
        synthesis="Noise preview",
    ),
]
