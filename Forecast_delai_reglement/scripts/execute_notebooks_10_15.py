"""Exécute les notebooks 10 à 15 avec un kernel neuf par notebook.

Usage : python scripts/execute_notebooks_10_15.py
Aucun fichier brut ou notebook 01–09 n'est modifié.
"""
from pathlib import Path
import argparse
import hashlib
import importlib.metadata
import json
import sys
import time
import nbformat
from nbclient import NotebookClient
from jupyter_client import KernelManager

ROOT=Path(__file__).resolve().parents[1]


def sha(path):
    h=hashlib.sha256()
    with path.open('rb') as f:
        for block in iter(lambda:f.read(1024*1024),b''):h.update(block)
    return h.hexdigest()


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--from-stage',type=int,default=10,choices=range(10,16))
    args=parser.parse_args()
    protected=list((ROOT/'data'/'raw').glob('*')) + [p for p in (ROOT/'notebooks').glob('*.ipynb') if int(p.name[:2])<10]
    before={str(p.relative_to(ROOT)):sha(p) for p in protected if p.is_file()}
    output=ROOT/'data'/'outputs'/'notebooks_10_15';output.mkdir(parents=True,exist_ok=True)
    report={'python':sys.version,'python_executable':sys.executable,'stages':[],
            'versions':{p:importlib.metadata.version(p) for p in ['pandas','numpy','matplotlib','nbformat','nbclient','ipykernel','openpyxl']},
            'protected_inputs':before,'publication_authorized':False}
    try:
        for stage in range(args.from_stage,16):
            path=next((ROOT/'notebooks').glob(f'{stage:02}_*.ipynb'))
            book=nbformat.read(path,as_version=4)
            for cell in book.cells:
                if cell.cell_type=='code':cell.outputs=[];cell.execution_count=None
            print('Exécution :',path.name,flush=True);start=time.monotonic()
            km=KernelManager(kernel_name='python3')
            km.kernel_spec.argv=[sys.executable,'-m','ipykernel_launcher','-f','{connection_file}']
            client=NotebookClient(book,km=km,timeout=600,allow_errors=False,
                                  resources={'metadata':{'path':str(ROOT/'notebooks')}})
            try:
                client.execute()
            except Exception as exc:
                report['stages'].append({'notebook':path.name,'status':'FAIL','error_type':type(exc).__name__})
                raise
            finally:
                # Avec un KernelManager fourni, fermer explicitement le kernel.
                if km.has_kernel:km.shutdown_kernel(now=True)
            nbformat.validate(book)
            code=[c for c in book.cells if c.cell_type=='code']
            assert all(c.execution_count is not None for c in code)
            assert not any(o.output_type=='error' for c in code for o in c.outputs)
            nbformat.write(book,path)
            report['stages'].append({'notebook':path.name,'status':'PASS','code_cells':len(code),
                                     'seconds':round(time.monotonic()-start,2),'sha256':sha(path)})
            print('OK :',path.name,flush=True)
    finally:
        report['protected_inputs_unchanged']=all((ROOT/p).is_file() and sha(ROOT/p)==h for p,h in before.items())
        (output/'execution_report.json').write_text(json.dumps(report,indent=2,ensure_ascii=False),encoding='utf-8')
    assert report['protected_inputs_unchanged'],'Un fichier protégé a changé.'
    print('Toutes les cellules demandées sont exécutées ; sources et notebooks 01–09 inchangés.',flush=True)


if __name__=='__main__':main()
