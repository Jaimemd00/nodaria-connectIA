import os
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from shield.config import Settings
from shield.main import create_app

TOKEN = "t" * 40


@pytest.fixture()
def settings(tmp_path: Path) -> Settings:
    return Settings(master_key=os.urandom(32), service_token=TOKEN, data_dir=tmp_path, session_ttl=900, permit_ttl=60)


@pytest.fixture()
def client(settings: Settings) -> TestClient:
    return TestClient(create_app(settings), headers={"X-Service-Token": TOKEN})
