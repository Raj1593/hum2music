from app.schemas import InstrumentRead

# Catalog only. Phase 1 does not synthesize or convert audio.
INSTRUMENT_LIBRARY: list[InstrumentRead] = [
    InstrumentRead(
        id="grand-piano",
        name="Grand Piano",
        family="Keys",
        description="Acoustic grand piano mapping (SoundFont / MIDI program 0).",
        synthesis="FluidSynth SoundFont (planned Phase 2)",
    ),
    InstrumentRead(
        id="electric-piano",
        name="Electric Piano",
        family="Keys",
        description="Rhodes-style electric piano.",
        synthesis="FluidSynth SoundFont (planned Phase 2)",
    ),
    InstrumentRead(
        id="nylon-guitar",
        name="Nylon Guitar",
        family="Guitar",
        description="Classical nylon-string guitar.",
        synthesis="FluidSynth SoundFont (planned Phase 2)",
    ),
    InstrumentRead(
        id="finger-bass",
        name="Fingered Bass",
        family="Bass",
        description="Electric finger bass.",
        synthesis="FluidSynth SoundFont (planned Phase 2)",
    ),
    InstrumentRead(
        id="string-ensemble",
        name="String Ensemble",
        family="Strings",
        description="Orchestral string section.",
        synthesis="FluidSynth SoundFont (planned Phase 2)",
    ),
    InstrumentRead(
        id="tenor-sax",
        name="Tenor Sax",
        family="Winds",
        description="Tenor saxophone.",
        synthesis="FluidSynth SoundFont (planned Phase 2)",
    ),
    InstrumentRead(
        id="drum-kit",
        name="Drum Kit",
        family="Percussion",
        description="Standard GM drum kit on MIDI channel 10.",
        synthesis="FluidSynth SoundFont (planned Phase 2)",
    ),
]
