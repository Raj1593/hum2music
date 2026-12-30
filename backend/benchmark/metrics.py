"""mir_eval metrics comparing reference notes with transcribed notes."""

import warnings

import mir_eval
import numpy as np

from benchmark.dataset import Note

ONSET_TOLERANCE = 0.05  # seconds, MIREX default
ONSET_TOLERANCE_WIDE = 0.10
PITCH_TOLERANCE = 50.0  # cents
FRAME_SECONDS = 0.01


def _hz(midi):
    return 440.0 * 2.0 ** ((np.asarray(midi, dtype=float) - 69.0) / 12.0)


def _arrays(notes):
    if not notes:
        return np.zeros((0, 2)), np.zeros(0)
    return np.array([[n.onset, n.offset] for n in notes], dtype=float), _hz([n.pitch for n in notes])


def _contour(notes, times):
    contour = np.zeros_like(times)
    for n in notes:
        mask = (times >= n.onset) & (times < n.offset)
        midi = np.full(mask.sum(), float(n.pitch))
        if n.slide_from is not None:
            progress = np.minimum(1.0, (times[mask] - n.onset) / n.slide_seconds)
            midi = n.slide_from + (n.pitch - n.slide_from) * progress
        contour[mask] = _hz(midi)
    return contour


def score(reference, estimate, duration: float) -> dict[str, float]:
    ref_i, ref_p = _arrays(reference)
    est_i, est_p = _arrays(estimate)
    t = mir_eval.transcription
    common = dict(onset_tolerance=ONSET_TOLERANCE, pitch_tolerance=PITCH_TOLERANCE)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", UserWarning)  # mir_eval warns when no notes were estimated
        p, r, f, _ = t.precision_recall_f1_overlap(ref_i, ref_p, est_i, est_p, offset_ratio=None, **common)
        _, _, f_off, _ = t.precision_recall_f1_overlap(ref_i, ref_p, est_i, est_p, **common)
        _, _, f_wide, _ = t.precision_recall_f1_overlap(
            ref_i, ref_p, est_i, est_p, onset_tolerance=ONSET_TOLERANCE_WIDE, pitch_tolerance=PITCH_TOLERANCE, offset_ratio=None
        )
        op, orr, of = t.onset_precision_recall_f1(ref_i, est_i, onset_tolerance=ONSET_TOLERANCE)
        _, _, of_wide = t.onset_precision_recall_f1(ref_i, est_i, onset_tolerance=ONSET_TOLERANCE_WIDE)
        times = np.arange(0.0, duration, FRAME_SECONDS)
        melody = mir_eval.melody.evaluate(times, _contour(reference, times), times, _contour(estimate, times), cent_tolerance=PITCH_TOLERANCE)
    return {
        "note_precision": float(p),
        "note_recall": float(r),
        "note_f1": float(f),
        "note_f1_with_offset": float(f_off),
        "note_f1_100ms": float(f_wide),
        "onset_precision": float(op),
        "onset_recall": float(orr),
        "onset_f1": float(of),
        "onset_f1_100ms": float(of_wide),
        "raw_pitch_accuracy": float(melody["Raw Pitch Accuracy"]),
        "raw_chroma_accuracy": float(melody["Raw Chroma Accuracy"]),
        "voicing_recall": float(melody["Voicing Recall"]),
        "overall_accuracy": float(melody["Overall Accuracy"]),
    }


def estimated_notes(result) -> list[Note]:
    return [Note(float(n.note), float(n.start), float(n.start) + float(n.duration)) for n in result.notes]
