import unittest
from decimal import Decimal

import pandas as pd
from streamlit.testing.v1 import AppTest

from opencell.billing.mrr_sections import (new_scenario, add_line, amounts, calculated_blocks,
                                         build_sections_reader, BLOCKS)
from opencell.billing.forecast_generator import generate_forecast
from opencell.billing.forecast_engine import scenarios_from_reader
from opencell.billing.referential import Referential


class MrrSectionsTests(unittest.TestCase):
    def states(self):
        states = {c: new_scenario() for c in ('BC', 'MC', 'WC')}
        for code in ('BC', 'MC'):
            state = states[code]
            uid = add_line(state)
            state['contracts'].loc[uid, ['end_customer', 'project_code', 'project_name', 'revenue_subcategory', 'deal_status']] = ['Client A', 'SUAAA-FR-X', 'Projet A', 'SaaS', 'Backlog']
            state['amounts']['Opening'].loc[uid, '2026-09-01'] = 100
            state['amounts']['Churn'].loc[uid, '2026-09-01'] = 10
            state['amounts']['New'].loc[uid, '2026-09-01'] = 25
        return states

    def test_monthly_rollforward_and_aligned_blocks(self):
        states = self.states()
        months = ['2026-09-01', '2026-10-01']
        reader = build_sections_reader(states, months)
        self.assertFalse(reader['errors'], reader['errors'])
        data = reader['data'].query("scenario == 'BC'")
        for block in BLOCKS:
            self.assertEqual(data.query('source_block == @block').end_customer.tolist(), ['Client A'] * 2)
        self.assertEqual(data.query("source_block == 'Opening'").amount.tolist(), [100, 115])
        self.assertEqual(data.query("source_block == 'Closing'").amount.tolist(), [115, 115])
        self.assertTrue(reader['metadata']['valid'])

    def test_services_independent_projects_survive_forecast(self):
        states = self.states()
        for n, amount in enumerate((50, 70)):
            uid = add_line(states['BC'], services=True)
            states['BC']['services'].loc[uid, ['end_customer', 'project_code', 'project_name', 'revenue_subcategory']] = ['Client A', f'PSAAA-FR-{n}', f'Prestation {n}', 'Expertise Services']
            states['BC']['amounts']['Professional Services'].loc[uid, '2026-09-01'] = amount
        reader = build_sections_reader(states, ['2026-09-01'])
        self.assertFalse(reader['errors'], reader['errors'])
        scenario = scenarios_from_reader(reader)['BC']
        self.assertEqual(len(scenario.services), 2)
        self.assertEqual({s.project_code for s in scenario.services}, {'PSAAA-FR-0', 'PSAAA-FR-1'})
        result = generate_forecast(reader, Referential(), closing='2026-08-01')
        self.assertFalse(result['errors'], result['errors'])
        service_rows = result['forecast_bc'].query("`Revenue category` == 'Services'")
        self.assertEqual(sum(service_rows['Base Amount Ex VAT']), Decimal(120))

    def test_rename_and_remove_keep_amounts_by_stable_id(self):
        state = self.states()['BC']
        original = state['contracts'].index[0]
        other = add_line(state)
        state['contracts'].loc[original, 'end_customer'] = 'Client renommé'
        state['contracts'] = state['contracts'].iloc[::-1]
        self.assertEqual(amounts(state, 'Opening', ['2026-09-01']).loc[original].iloc[0], 100)
        state['contracts'] = state['contracts'].drop(index=other)
        self.assertEqual(calculated_blocks(state, ['2026-09-01'])['Closing'].loc[original].iloc[0], 115)

    def test_invalid_contract_and_duplicate_are_blocked(self):
        states = self.states()
        state = states['BC']
        uid = add_line(state)
        state['contracts'].loc[uid] = state['contracts'].iloc[0]
        self.assertTrue(build_sections_reader(states, ['2026-09-01'])['errors'])

    def test_negative_closing_and_negative_input_block_validation(self):
        for movement, value in [('Churn', 200), ('New', -20)]:
            states = self.states()
            uid = states['BC']['contracts'].index[0]
            states['BC']['amounts'][movement].loc[uid, '2026-09-01'] = value
            reader = build_sections_reader(states, ['2026-09-01', '2026-10-01'])
            self.assertFalse(reader['metadata']['valid'])
            self.assertTrue(reader['errors'])

    def test_ui_sync_edits_months_and_scenarios(self):
        app = AppTest.from_string('''
import streamlit as st
from opencell.ui.mrr_creator import render_mrr_creator
st.session_state.setdefault('mrr_section_months', ['2026-09-01'])
render_mrr_creator()
''', default_timeout=20).run()
        self.assertFalse(app.exception)
        app.button(key='mrr_add_BC_Opening').click().run()
        self.assertFalse(app.exception)
        widget = next(e for e in app.dataframe if 'mrr_sections_BC_Opening_' in e.proto.id)
        key = widget.proto.id.split('-')[-1]
        app.session_state[key] = {'edited_rows': {0: {'end_customer': 'Client test', 'project_code': 'SU-TEST',
            'revenue_subcategory': 'SaaS', '2026-09-01': 100}}, 'added_rows': [], 'deleted_rows': []}
        app.run()
        self.assertFalse(app.exception)
        state = app.session_state['mrr_sections']['BC']
        self.assertEqual(state['contracts'].iloc[0]['end_customer'], 'Client test')
        for block in BLOCKS:
            widget = next(e for e in app.dataframe if f'mrr_sections_BC_{block}_' in e.proto.id)
            self.assertEqual(widget.value.iloc[0]['end_customer'], 'Client test')
        self.assertTrue(app.session_state['mrr_sections']['MC']['contracts'].empty)
        app.date_input[0].set_value(pd.Timestamp('2026-11-01').date())
        app.button(key='FormSubmitter:mrr_add_month_form-Ajouter la colonne mois').click().run()
        self.assertFalse(app.exception)
        self.assertEqual(app.session_state['mrr_section_months'], ['2026-09-01', '2026-10-01', '2026-11-01'])
        opening = next(e for e in app.dataframe if 'mrr_sections_BC_Opening_' in e.proto.id)
        self.assertEqual(opening.value.iloc[0]['2026-10-01'], 100)
        app.button(key='mrr_add_BC_New').click().run()
        self.assertFalse(app.exception)
        self.assertEqual(len(app.session_state['mrr_sections']['BC']['contracts']), 2)
