import json

from garminreader import config

NOTEBOOK = config.PROJECT_ROOT / "notebooks" / "walkthrough.ipynb"


def test_the_walkthrough_is_committed_without_outputs() -> None:
    """Run, the notebook shows real training data; the repository is public, so outputs stay out."""
    cells = json.loads(NOTEBOOK.read_text())["cells"]
    executed = [i for i, cell in enumerate(cells) if cell.get("outputs") or cell.get("execution_count")]
    assert not executed, f"Clear the outputs of cells {executed} before committing"
