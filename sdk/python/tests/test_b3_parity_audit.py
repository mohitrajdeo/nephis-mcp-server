"""Wave B3 offline unit tests: Mnemon /v1/db routing, 403/410 remediation, cohort reservation validation, CLI SDK parity."""
import io
import contextlib
from unittest.mock import MagicMock, patch
import pytest

from nephis import NephisClient
from nephis.exceptions import remediation_for_status
from thanaton.exceptions import _remediation_for_status as thanaton_remediation
from mnemon.client import MnemonClient
from mnemon import cli as mnemon_cli


def test_remediation_403_isolation_mode_and_410_pitr_dropped():
    r402 = remediation_for_status(402)
    r403 = remediation_for_status(403)
    r410 = remediation_for_status(410)
    assert "402" in r402 and "ISOLATION_MODE_FORBIDDEN" not in r402
    assert "ISOLATION_MODE_FORBIDDEN" in r403
    assert "410" in r410 and "PITR_DROPPED" in r410

    assert "ISOLATION_MODE_FORBIDDEN" in thanaton_remediation(403)
    assert "PITR_DROPPED" in thanaton_remediation(410)


def test_cohort_reservation_validates_all_six_required_fields():
    client = NephisClient(base_url="http://127.0.0.1:1", api_key="mrd_live_testkey123456")
    with pytest.raises(ValueError, match="duration_min"):
        client.create_cohort_reservation({
            "expected_students": 50,
            "exam_start": "2026-12-21T10:00:00Z",
        })
    with pytest.raises(ValueError, match="lab_id"):
        client.create_cohort_reservation({
            "expected_students": 50,
            "exam_start": "2026-12-21T10:00:00Z",
            "duration_min": 90,
            "target_mesh_kind": "sandbox",
            "lead_time_min": 15,
        })


@patch("mnemon.client._session.post")
def test_mnemon_client_gateway_vs_direct_branch_url(mock_post):
    mock_resp = MagicMock()
    mock_resp.ok = True
    mock_resp.json.return_value = {"branch": "stu-1", "isolation_mode": "logical"}
    mock_post.return_value = mock_resp

    gw_client = MnemonClient(api_url="https://nephis.theeducode.com", api_key="mrd_live_test")
    gw_client.create_project_branch("mn_prj_42", name="stu-1", isolation_mode="logical")
    assert mock_post.call_args[0][0] == "https://nephis.theeducode.com/v1/db/v1/projects/mn_prj_42/branches"

    direct_client = MnemonClient(api_url="http://localhost:9090", api_key="mrd_live_test")
    direct_client.create_project_branch("mn_prj_42", name="stu-1", isolation_mode="logical")
    assert mock_post.call_args[0][0] == "http://localhost:9090/v1/projects/mn_prj_42/branches"


def test_mnemon_cli_cmd_sdk_points_to_unified_packages():
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        mnemon_cli.cmd_sdk(None)
    out = buf.getvalue()
    assert "pip install nephis" in out
    assert "@nephis/sdk" in out
    assert "mnemon-db" not in out
