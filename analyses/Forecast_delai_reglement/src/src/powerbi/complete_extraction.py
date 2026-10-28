"""Read-only, count-checked extraction by disjoint invoice-month partitions."""
from datetime import datetime, timezone
import calendar
import time
from queries import FACT_REVENUE_QUERY, parse_execute_queries_rows

SUMMARY_QUERY = """EVALUATE ROW("Rows",COUNTROWS('Fact_Revenue'),
"InvoiceMax",MAX('Fact_Revenue'[Invoice date]),
"PaidMax",MAX('Fact_Revenue'[Date paid]))"""
INVENTORY_QUERY = """EVALUATE GROUPBY(
ADDCOLUMNS('Fact_Revenue',"YM",FORMAT('Fact_Revenue'[Invoice date],"yyyy-MM")),
[YM],"Rows",COUNTX(CURRENTGROUP(),1))"""


def extract_complete(client, workspace_id, dataset_id, progress=None):
    """Reject partial HTTP-200 results; retain duplicates belonging to source rows.

    The API does not guarantee a snapshot across calls. Counts before/after and
    partition counts detect common changes, but cannot prove full immutability.
    """
    if progress is None:
        progress=lambda message:print(message,flush=True)
    def query(dax):
        for attempt in range(4):
            try:
                result=client.execute_query(dataset_id,dax,workspace_id)
                break
            except RuntimeError as exc:
                transient=any(f'HTTP : {status}' in str(exc) for status in (429,500,502,503,504))
                if not transient or attempt==3:raise
                progress(f'Transient API failure; retry {attempt+1}/3')
                time.sleep(2**(attempt+1))
        time.sleep(.55)  # Respect the documented request rate for this job.
        return parse_execute_queries_rows(result)

    before=query(SUMMARY_QUERY)[0]
    inventory=query(INVENTORY_QUERY)
    if sum(int(p['Rows']) for p in inventory)!=int(before['Rows']):
        raise RuntimeError('Inventory count differs from source count; retry on a stable model.')
    batches=[]
    def read_partition(predicate, expected, year=None, month=None, first=1, last=None):
        table="FILTER('Fact_Revenue', "+predicate+")"
        dax=FACT_REVENUE_QUERY.replace("    'Fact_Revenue',",'    '+table+',',1)
        try:
            rows=query(dax)
            if len(rows)==expected:
                batches.append({'filter':predicate,'expected':expected,'received':len(rows)})
                return rows
            problem=f'Expected {expected} rows; received {len(rows)}'
        except RuntimeError as exc:
            # Only split partial-result responses. Auth and other failures propagate.
            problem=str(exc)
            if 'Partial' not in problem: raise
        if year is None or first>=last:
            raise RuntimeError('Incomplete partition: '+problem+'; '+predicate)
        middle=(first+last)//2
        result=[]
        for low,high in [(first,middle),(middle+1,last)]:
            cond=(f"'Fact_Revenue'[Invoice date]>=DATE({year},{month},{low}) && "
                  f"'Fact_Revenue'[Invoice date]<DATE({year},{month},{high})+1")
            count=int(query(f'''EVALUATE ROW("Rows",COUNTROWS(FILTER('Fact_Revenue',{cond})))''')[0].get('Rows') or 0)
            if count:result.extend(read_partition(cond,count,year,month,low,high))
        if len(result)!=expected:raise RuntimeError('Source changed during partition subdivision.')
        return result

    all_rows=[]
    for index,part in enumerate(sorted(inventory,key=lambda p:p.get('YM') or '')):
        ym=part.get('YM'); count=int(part['Rows'])
        if not ym:
            rows=read_partition("ISBLANK('Fact_Revenue'[Invoice date])",count)
        else:
            year,month=map(int,ym.split('-')); last=calendar.monthrange(year,month)[1]
            predicate=(f"'Fact_Revenue'[Invoice date]>=DATE({year},{month},1) && "
                       f"'Fact_Revenue'[Invoice date]<DATE({year},{month},{last})+1")
            rows=read_partition(predicate,count,year,month,1,last)
        all_rows.extend(rows)
        if (index+1)%10==0 or index+1==len(inventory):
            progress(f'Partitions {index+1}/{len(inventory)} ; rows {len(all_rows)}/{before["Rows"]}')
    after=query(SUMMARY_QUERY)[0]
    if before!=after or len(all_rows)!=int(after['Rows']):
        raise RuntimeError('Source summary changed or extraction incomplete; no canonical file published.')
    manifest={'extracted_at_utc':datetime.now(timezone.utc).isoformat(),
        'workspace_id':workspace_id,'dataset_id':dataset_id,'source_before':before,'source_after':after,
        'rows_received':len(all_rows),'partitions':batches,'counts_verified':True,
        'snapshot_atomic':False,'filter_policy':'all invoice months, including blank dates; no business filter'}
    return all_rows,manifest
