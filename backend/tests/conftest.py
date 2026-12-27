import pytest

from backend.app import config, database


@pytest.fixture(autouse=True)
def _isolate_test_data_dir(tmp_path, monkeypatch):
    """Prevent pytest from ever reading or mutating the developer's real ./data/cmyk_gen.db."""
    test_data_dir = tmp_path / "cmyk_test_data"
    test_data_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(config.settings, "data_dir", test_data_dir)
    monkeypatch.setattr(config.settings, "db_path", test_data_dir / "cmyk_gen.db")
    monkeypatch.setattr(config.settings, "default_spoolman_url", "")
    database.init_db(db_url=f"sqlite:///{test_data_dir / 'cmyk_gen.db'}")
    yield
