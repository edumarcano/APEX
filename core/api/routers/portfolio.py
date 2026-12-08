"""Read-only portfolio endpoint; connector-backed collection is not enabled."""

from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends

from core.config import DEMO_MODE, is_dev_mode
from core.portfolio.demo import build_portfolio, utc_now
from core.portfolio.models import PortfolioMode, PortfolioResponse
from core.settings import get_settings_store

router = APIRouter(tags=["portfolio"])


@router.get("/api/v1/portfolio", response_model=PortfolioResponse)
def get_portfolio(now: Annotated[datetime, Depends(utc_now)]) -> PortfolioResponse:
    mode: PortfolioMode = "production"
    if DEMO_MODE:
        mode = "demo"
    elif is_dev_mode() and get_settings_store().get_snapshot().ask_apex.sandbox_mode:
        mode = "sandbox"
    return build_portfolio(mode, clock=lambda: now)
