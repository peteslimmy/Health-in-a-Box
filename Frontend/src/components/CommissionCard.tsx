import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useUser } from '../auth/AuthContext';
import { api } from '../lib/api';
import { formatDate } from '../lib/format';
import type { CommissionMode, CommissionRate, CommissionState } from '../lib/types';
import { CommissionModeChoice } from './CommissionModeChoice';
import { Button, Card, ErrorNotice, Field, Input, Loading, Notice, Table, Td, Th } from './ui';

type Row = { rate: string; exempt: boolean };

const latest = (state: { current: CommissionRate | null; upcoming: CommissionRate | null }) => state.upcoming ?? state.current;
const rowFor = (rate: CommissionRate | null): Row => ({ rate: rate && !rate.exempt ? rate.rate : '', exempt: rate?.exempt ?? false });
const validRate = (value: string) => /^\d+(\.\d{1,4})?$/.test(value.trim()) && Number(value) <= 100;
const describe = (rate: CommissionRate | null) => (!rate ? null : rate.exempt ? 'Exempt' : `${rate.rate}%`);

/** Departments charged at a rate of their own, whatever mode the hospital is recorded in. */
const hasDepartmentRates = (state: CommissionState) => state.departments.some((d) => latest(d) && !latest(d)!.exempt);

function RateText({ state }: { state: { current: CommissionRate | null; upcoming: CommissionRate | null } }) {
  return (
    <>
      {describe(state.current) ?? <span className="text-slate-400">—</span>}
      {state.upcoming && (
        <span className="block text-xs text-slate-500">
          {describe(state.upcoming)} from {formatDate(state.upcoming.effectiveFrom)}
        </span>
      )}
    </>
  );
}

function Editor({ hospitalId, state, onDone }: { hospitalId: string; state: CommissionState; onDone: () => void }) {
  const queryClient = useQueryClient();
  const startGeneral = rowFor(latest(state.general)).rate;
  const [mode, setMode] = useState<CommissionMode>(state.mode);
  const [general, setGeneral] = useState(startGeneral);
  const [from, setFrom] = useState(state.asAt);
  const [rows, setRows] = useState<Record<string, Row>>(() => Object.fromEntries(state.departments.map((d) => [d.id, rowFor(latest(d))])));
  const [filter, setFilter] = useState('');

  // Only what actually changed is sent, so rates already in use are left alone.
  const changed = state.departments.filter((department) => {
    const row = rows[department.id];
    const before = rowFor(latest(department));
    if (!row.exempt && row.rate.trim() === '') return false;
    return row.exempt !== before.exempt || (!row.exempt && Number(row.rate) !== Number(before.rate || NaN));
  });
  const generalChanged = Number(general) !== Number(startGeneral || NaN);
  const invalid = [
    ...(validRate(general) ? [] : ['Enter the general rate, from 0 to 100 with up to four decimals.']),
    ...(mode === 'PER_DEPARTMENT'
      ? changed.filter((d) => !rows[d.id].exempt && !validRate(rows[d.id].rate)).map((d) => `${d.name}: enter a rate from 0 to 100.`)
      : []),
    ...(from ? [] : ['Choose the date the rates apply from.']),
  ];
  const withoutRate = mode === 'PER_DEPARTMENT' ? state.departments.filter((d) => d.isActive && !rows[d.id].exempt && rows[d.id].rate.trim() === '').length : 0;

  const save = useMutation({
    mutationFn: () =>
      api<CommissionState>(`/hospitals/${hospitalId}/commission`, {
        method: 'PUT',
        body: {
          mode,
          effectiveFrom: from,
          ...((generalChanged || !state.general.current) && { generalRate: Number(general) }),
          ...(mode === 'PER_DEPARTMENT' && {
            departments: changed.map((d) => (rows[d.id].exempt ? { departmentId: d.id, exempt: true } : { departmentId: d.id, rate: Number(rows[d.id].rate) })),
          }),
        },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['commission', hospitalId] });
      void queryClient.invalidateQueries({ queryKey: ['hospital', hospitalId] });
      void queryClient.invalidateQueries({ queryKey: ['rules'] });
      onDone();
    },
  });

  const set = (id: string, patch: Partial<Row>) => setRows((value) => ({ ...value, [id]: { ...value[id], ...patch } }));
  const visible = state.departments.filter((d) => `${d.name} ${d.code}`.toLowerCase().includes(filter.trim().toLowerCase()));
  const fillBlank = () =>
    setRows((value) => Object.fromEntries(Object.entries(value).map(([id, row]) => [id, !row.exempt && row.rate.trim() === '' ? { ...row, rate: general } : row])));

  return (
    <form
      className="space-y-4"
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <CommissionModeChoice value={mode} onChange={setMode} />
      <div className="grid max-w-2xl gap-3 sm:grid-cols-2">
        <Field label="General rate (%)" hint={mode === 'PER_DEPARTMENT' ? 'Applied to scheme (HMO & NHIS) bills' : 'Applied to every department and to scheme bills'}>
          {(id) => <Input id={id} inputMode="decimal" value={general} onChange={(event) => setGeneral(event.target.value)} />}
        </Field>
        <Field label="Applies from" hint="Reports from this date use the new rates. Posted charges keep their rate.">
          {(id) => <Input id={id} type="date" value={from} onChange={(event) => setFrom(event.target.value)} />}
        </Field>
      </div>

      {mode === 'PER_DEPARTMENT' && (
        <div className="space-y-2">
          {state.departments.length === 0 ? (
            <Notice tone="neutral">This hospital has no departments yet. Add them, or upload its first report, then set each percentage here.</Notice>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Input aria-label="Find a department" placeholder="Find a department…" className="max-w-xs" value={filter} onChange={(event) => setFilter(event.target.value)} />
                <Button variant="secondary" disabled={!validRate(general)} onClick={fillBlank}>
                  Fill blanks with the general rate
                </Button>
              </div>
              <div className="max-h-[28rem] overflow-auto rounded-lg border border-slate-200">
                <Table caption="Percentage per department">
                  <thead>
                    <tr>
                      <Th>Department</Th>
                      <Th>Rate (%)</Th>
                      <Th>Exempt</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((d) => (
                      <tr key={d.id}>
                        <Td>
                          {d.name}
                          <span className="block font-mono text-xs text-slate-500">{d.code}</span>
                        </Td>
                        <Td>
                          <Input
                            aria-label={`Rate for ${d.name}`}
                            inputMode="decimal"
                            className="w-28"
                            disabled={rows[d.id].exempt}
                            value={rows[d.id].exempt ? '' : rows[d.id].rate}
                            onChange={(event) => set(d.id, { rate: event.target.value })}
                          />
                        </Td>
                        <Td>
                          <input type="checkbox" aria-label={`${d.name} is exempt`} checked={rows[d.id].exempt} onChange={(event) => set(d.id, { exempt: event.target.checked })} />
                        </Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </div>
              {withoutRate > 0 && (
                <Notice tone="warn">
                  {withoutRate} department{withoutRate === 1 ? ' has' : 's have'} no percentage. Charges cannot be calculated for a report that includes them until each is set or marked exempt.
                </Notice>
              )}
            </>
          )}
        </div>
      )}
      {mode === 'UNIFORM' && hasDepartmentRates(state) && (
        <Notice tone="warn">Department percentages stop on the day before the date above. Exemptions stay in place.</Notice>
      )}

      {invalid.length > 0 && (
        <ul role="alert" className="list-disc rounded-md border border-amber-200 bg-amber-50 py-2 pl-8 pr-3 text-sm text-amber-900">
          {invalid.slice(0, 5).map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      )}
      <ErrorNotice error={save.error} />
      <div className="flex gap-2">
        <Button type="submit" loading={save.isPending} disabled={invalid.length > 0}>
          Save commission
        </Button>
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** One rate for the hospital or one per department; only a super admin can change it. */
export function CommissionCard({ hospitalId }: { hospitalId: string }) {
  const user = useUser();
  const [editing, setEditing] = useState(false);
  const commission = useQuery({ queryKey: ['commission', hospitalId], queryFn: () => api<CommissionState>(`/hospitals/${hospitalId}/commission`) });
  const canEdit = !!user?.permissions.includes('charge_rules.manage') && !!user.roleCodes.includes('SUPER_ADMIN');
  const state = commission.data;
  const perDepartment = state?.mode === 'PER_DEPARTMENT';
  const missing = state && perDepartment ? state.departments.filter((d) => d.isActive && !latest(d)).length : 0;

  return (
    <Card
      title="Commission"
      actions={
        canEdit &&
        state &&
        !editing && (
          <Button variant="secondary" onClick={() => setEditing(true)}>
            Change commission
          </Button>
        )
      }
    >
      {commission.isLoading && <Loading />}
      <ErrorNotice error={commission.error} />
      {state && editing && <Editor hospitalId={hospitalId} state={state} onDone={() => setEditing(false)} />}
      {state && !editing && (
        <div className="space-y-3">
          <p className="text-sm text-slate-700">
            <span className="font-medium">{perDepartment ? 'Different percentage per department' : 'Same percentage across the hospital'}</span>
            {perDepartment && state.since ? ` for reports from ${formatDate(state.since)}` : ''}
          </p>
          <div className="text-sm text-slate-700">
            General rate{perDepartment ? ' (scheme bills)' : ''}: <RateText state={state.general} />
          </div>
          {!latest(state.general) && <Notice tone="warn">No general rate is set. Set it before calculating charges.</Notice>}
          {missing > 0 && (
            <Notice tone="warn">
              {missing} department{missing === 1 ? ' has' : 's have'} no percentage yet.
            </Notice>
          )}
          {!perDepartment && state.departments.some((d) => latest(d)) && (
            <Notice tone="neutral">The departments below have a rate or exemption of their own, which applies instead of the general rate.</Notice>
          )}
          {state.departments.some((d) => perDepartment || latest(d)) && (
            <div className="max-h-96 overflow-auto rounded-lg border border-slate-200">
              <Table caption="Commission by department">
                <thead>
                  <tr>
                    <Th>Department</Th>
                    <Th numeric>Commission</Th>
                  </tr>
                </thead>
                <tbody>
                  {state.departments.filter((d) => perDepartment || latest(d)).map((d) => (
                    <tr key={d.id}>
                      <Td>{d.name}</Td>
                      <Td numeric>{latest(d) ? <RateText state={d} /> : <span className="text-amber-700">Not set</span>}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
          )}
          {state.channelRules > 0 && (
            <p className="text-xs text-slate-500">Some payment channels have their own charge rules; see the agreement below.</p>
          )}
        </div>
      )}
    </Card>
  );
}
