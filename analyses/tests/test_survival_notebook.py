"""Regression checks on the functions actually defined in notebook 04_2."""
import ast, json, sys, unittest
from pathlib import Path
import numpy as np
import pandas as pd
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'src'))
from prediction import final_pipeline as fp, baseline as bl
NOTEBOOK=ROOT/'notebooks/04_survival_model_2.ipynb'
CELLS=json.loads(NOTEBOOK.read_text(encoding='utf-8'))['cells']
NAMESPACE={'pd':pd,'np':np,'fp':fp,'bl':bl}
for cell in CELLS:
 if cell['cell_type']=='code':
  source=''.join(cell['source'])
  tree=ast.parse(source)
  for node in tree.body:
   if isinstance(node,ast.FunctionDef) and node.name in ['split_dates','prepare','score_truth']:
    exec(compile(ast.Module(body=[node],type_ignores=[]),str(NOTEBOOK),'exec'),NAMESPACE)

class NotebookRegression(unittest.TestCase):
 def test_same_day_never_crosses_split(self):
  data=pd.DataFrame({'Invoice_Date':pd.to_datetime(['2025-01-01']*7+['2025-02-01']*3)})
  a,b,date=NAMESPACE['split_dates'](data,.8)
  self.assertEqual(len(a)+len(b),10)
  self.assertLess(a.Invoice_Date.max(),b.Invoice_Date.min())
 def test_censoring_uses_observation_date(self):
  data=pd.DataFrame({'Invoice_Date':pd.to_datetime(['2025-01-01']*2),'Date_Paid':pd.to_datetime(['2025-01-10','2025-04-01'])})
  d,e=NAMESPACE['score_truth'](data,pd.Timestamp('2025-02-01'))
  np.testing.assert_equal(d,[9,31]); np.testing.assert_equal(e,[True,False])
 def test_final_tree_count_parameter_is_forwarded(self):
  import inspect
  self.assertIn('n_estimators=rsf_trees',inspect.getsource(fp.run_walkforward))
 def test_future_targets_cannot_change_forecast_features(self):
  data=pd.read_parquet(ROOT/'data/processed/survival_dataset.parquet')
  data=data[data.Survival_Eligible.eq(True)].copy()
  for c in ['Invoice_Date','Date_Paid']: data[c]=pd.to_datetime(data[c])
  cutoff=pd.Timestamp('2024-01-01')
  history=data[data.Invoice_Date<=cutoff].copy()
  payload=data[data.Invoice_Date>cutoff].head(8).copy()
  _,q,b=NAMESPACE['prepare'](history,payload,cutoff)
  payload['Date_Paid']=pd.Timestamp('2099-01-01')
  history.loc[history.Date_Paid>cutoff,'Date_Paid']=pd.Timestamp('2099-01-01')
  _,qq,bb=NAMESPACE['prepare'](history,payload,cutoff)
  pd.testing.assert_frame_equal(b,bb)
  cols=[c for c in q if c.startswith('Hist_')]
  pd.testing.assert_frame_equal(q[cols],qq[cols])
if __name__=='__main__': unittest.main()
