from fastapi import APIRouter, HTTPException, status

from app.instruments import INSTRUMENT_LIBRARY
from app.schemas import InstrumentRead

router = APIRouter(prefix="/instruments", tags=["instruments"])


@router.get("", response_model=list[InstrumentRead])
def list_instruments() -> list[InstrumentRead]:
    return INSTRUMENT_LIBRARY


@router.get("/{instrument_id}", response_model=InstrumentRead)
def get_instrument(instrument_id: str) -> InstrumentRead:
    for instrument in INSTRUMENT_LIBRARY:
        if instrument.id == instrument_id:
            return instrument
    raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Instrument not found")
