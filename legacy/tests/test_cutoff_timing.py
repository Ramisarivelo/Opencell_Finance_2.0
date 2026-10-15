"""Tests de l'indicateur de durée des générations cut-off."""
import unittest
from unittest.mock import patch

import streamlit as st

from opencell.ui.cutoff_timing import render_processing_time, timed_processing


class CutoffTimingTests(unittest.TestCase):
    def test_processing_duration_is_kept_in_session(self):
        key = "test_cutoff_processing_seconds"
        st.session_state.pop(key, None)
        with patch("opencell.ui.cutoff_timing.st.spinner") as spinner:
            spinner.return_value.__enter__.return_value = None
            spinner.return_value.__exit__.return_value = False
            with timed_processing(key, "Traitement", enabled=True):
                pass
        self.assertIsInstance(st.session_state[key], float)
        spinner.assert_called_once_with("Traitement", show_time=True)

    def test_disabled_processing_does_not_render_spinner_but_records_duration(self):
        key = "test_cutoff_processing_disabled_seconds"
        st.session_state.pop(key, None)
        with patch("opencell.ui.cutoff_timing.st.spinner") as spinner:
            with timed_processing(key, "Traitement", enabled=False):
                pass
        spinner.assert_not_called()
        self.assertGreaterEqual(st.session_state[key], 0.0)

    def test_display_is_silent_without_previous_duration(self):
        key = "test_cutoff_processing_missing_seconds"
        st.session_state.pop(key, None)
        with patch("opencell.ui.cutoff_timing.st.caption") as caption:
            render_processing_time(key)
        caption.assert_not_called()


if __name__ == "__main__":
    unittest.main()
