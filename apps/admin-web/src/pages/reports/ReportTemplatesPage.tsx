import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { issueToKey, reportTemplateSchema, REPORT_LINE_SIDES, REPORT_LINE_TYPES, REPORT_TEMPLATE_BASES } from '@cssl/shared-validation';
import { api } from '../../lib/api';
import { useErrorText, useFmt } from '../../lib/hooks';
import { useAuth } from '../../stores/auth';
import { Alert, Badge, Button, Card, DataTable, Field, Input, Modal, PageHeader, Select, Spinner, Textarea, useSuccess } from '../../components/ui';

interface Line {
  key: string; type: string; label: string; labelGu: string | null; side: string;
  groupCodes: string[]; accountCodes: string[]; totalOf: string[];
}
interface Template {
  id: string; code: string; name: string; nameGu: string | null; description: string | null; basis: string;
  lines: Line[]; status: 'ACTIVE' | 'INACTIVE'; version: number; updatedAt: string;
}
/** The editor keeps code lists as the text the user types ("1001, 1002"). */
interface EditLine extends Omit<Line, 'groupCodes' | 'accountCodes' | 'totalOf' | 'labelGu'> { labelGu: string; groupCodes: string; accountCodes: string; totalOf: string }
interface Draft { id: string | null; code: string; name: string; nameGu: string; description: string; basis: string; lines: EditLine[] }

const splitCodes = (s: string) => s.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);
const emptyLine = (): EditLine => ({ key: '', type: 'LINE', label: '', labelGu: '', side: 'DEBIT', groupCodes: '', accountCodes: '', totalOf: '' });
const toDraft = (t: Template | null): Draft => t
  ? {
    id: t.id, code: t.code, name: t.name, nameGu: t.nameGu ?? '', description: t.description ?? '', basis: t.basis,
    lines: t.lines.map((l) => ({ ...l, labelGu: l.labelGu ?? '', groupCodes: l.groupCodes.join(', '), accountCodes: l.accountCodes.join(', '), totalOf: l.totalOf.join(', ') })),
  }
  : { id: null, code: '', name: '', nameGu: '', description: '', basis: 'BALANCE', lines: [emptyLine()] };

/**
 * Configurable report templates (a configurable template, subject to review by the society's auditor and legal
 * advisor). Each line adds up account groups and accounts; total lines add up earlier lines.
 */
export function ReportTemplatesPage() {
  const { t } = useTranslation();
  const fmt = useFmt();
  const navigate = useNavigate();
  const can = useAuth((s) => s.can);
  const qc = useQueryClient();
  const success = useSuccess();
  const errorText = useErrorText();
  const [draft, setDraft] = useState<Draft | null>(null);
  const list = useQuery({ queryKey: ['report-templates'], queryFn: () => api.get<Template[]>('/reports/templates') });
  const status = useMutation({
    mutationFn: (x: { id: string; status: 'ACTIVE' | 'INACTIVE' }) => api.post(`/reports/templates/${x.id}/status`, { status: x.status }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['report-templates'] });
      qc.invalidateQueries({ queryKey: ['reports-catalogue'] });
      success(t('reports:templates.saved'));
    },
  });
  const manage = can('reports.templates.manage');

  return (
    <div className="space-y-4">
      <PageHeader title={t('reports:templates.title')} subtitle={t('reports:templates.subtitle')}
        actions={manage && <Button onClick={() => setDraft(toDraft(null))}>{t('reports:templates.new')}</Button>} />
      <Alert>{t('reports:templateNote')}</Alert>
      {status.isError && <Alert tone="error">{errorText(status.error)}</Alert>}
      <Card>
        {list.isLoading ? <Spinner /> : (
          <DataTable<Template>
            rows={list.data ?? []}
            rowKey={(r) => r.id}
            empty={t('reports:templates.none')}
            columns={[
              { key: 'code', header: t('reports:templates.code'), render: (r) => <span className="font-mono">{r.code}</span> },
              { key: 'name', header: t('reports:templates.name'), render: (r) => fmt.local(r.name, r.nameGu) },
              { key: 'basis', header: t('reports:templates.basis'), render: (r) => t(`reports:templates.bases.${r.basis}`) },
              { key: 'lines', header: t('reports:templates.lines'), render: (r) => t('reports:templates.lineCount', { count: r.lines.length }) },
              { key: 'version', header: t('reports:filters.status'), render: (r) => <span className="flex items-center gap-2"><Badge tone={r.status === 'ACTIVE' ? 'green' : 'slate'}>{t(`reports:templates.statuses.${r.status}`)}</Badge><span className="text-xs text-slate-500">{t('reports:templates.version', { version: r.version })}</span></span> },
              {
                key: 'actions', header: '', render: (r) => (
                  <span className="flex flex-wrap justify-end gap-2">
                    {r.status === 'ACTIVE' && <Button variant="secondary" onClick={() => navigate(`/reports?code=${encodeURIComponent(`template:${r.code}`)}`)}>{t('reports:templates.run')}</Button>}
                    {manage && <Button variant="secondary" onClick={() => setDraft(toDraft(r))}>{t('common:edit')}</Button>}
                    {manage && <Button variant="ghost" loading={status.isPending && status.variables?.id === r.id}
                      onClick={() => status.mutate({ id: r.id, status: r.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE' })}>
                      {r.status === 'ACTIVE' ? t('reports:templates.deactivate') : t('reports:templates.activate')}
                    </Button>}
                  </span>
                ),
              },
            ]}
          />
        )}
      </Card>
      {draft && <TemplateEditor draft={draft} onClose={() => setDraft(null)} />}
    </div>
  );
}

function TemplateEditor({ draft: initial, onClose }: { draft: Draft; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const success = useSuccess();
  const errorText = useErrorText();
  const [d, setD] = useState<Draft>(initial);
  const [errors, setErrors] = useState<Record<string, { message: string; params?: Record<string, unknown> }>>({});
  const save = useMutation({
    mutationFn: (body: unknown) => (d.id ? api.put(`/reports/templates/${d.id}`, body) : api.post('/reports/templates', body)),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['report-templates'] });
      qc.invalidateQueries({ queryKey: ['reports-catalogue'] });
      success(t('reports:templates.saved'));
      onClose();
    },
  });
  const setLine = (i: number, patch: Partial<EditLine>) => setD({ ...d, lines: d.lines.map((l, k) => (k === i ? { ...l, ...patch } : l)) });
  const move = (i: number, by: number) => {
    const lines = [...d.lines];
    const [l] = lines.splice(i, 1);
    lines.splice(i + by, 0, l);
    setD({ ...d, lines });
  };
  const err = (path: string) => errors[path];
  const submit = () => {
    const body = {
      code: d.code, name: d.name, nameGu: d.nameGu, description: d.description, basis: d.basis,
      lines: d.lines.map((l) => ({
        key: l.key, type: l.type, label: l.label, labelGu: l.labelGu, side: l.side,
        groupCodes: l.type === 'LINE' ? splitCodes(l.groupCodes) : [], accountCodes: l.type === 'LINE' ? splitCodes(l.accountCodes) : [],
        totalOf: l.type === 'TOTAL' ? splitCodes(l.totalOf) : [],
      })),
    };
    const parsed = reportTemplateSchema.safeParse(body);
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((i) => [i.path.join('.'), (({ code, params }) => ({ message: code, params }))(issueToKey(i))])));
      return;
    }
    setErrors({});
    save.mutate(body);
  };

  return (
    <Modal open wide title={d.id ? t('reports:templates.edit') : t('reports:templates.new')} onClose={onClose}
      footer={<>
        <Button variant="secondary" onClick={onClose}>{t('common:cancel')}</Button>
        <Button loading={save.isPending} onClick={submit}>{t('common:save')}</Button>
      </>}>
      <div className="space-y-4">
        <Alert>{t('reports:templateNote')}</Alert>
        {save.isError && <Alert tone="error">{errorText(save.error)}</Alert>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('reports:templates.code')} required error={err('code')}>
            <Input value={d.code} disabled={!!d.id} onChange={(e) => setD({ ...d, code: e.target.value.toUpperCase() })} />
          </Field>
          <Field label={t('reports:templates.basis')} required>
            <Select value={d.basis} onChange={(e) => setD({ ...d, basis: e.target.value })}>
              {REPORT_TEMPLATE_BASES.map((b) => <option key={b} value={b}>{t(`reports:templates.bases.${b}`)}</option>)}
            </Select>
          </Field>
          <Field label={t('reports:templates.name')} required error={err('name')}><Input value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} /></Field>
          <Field label={t('reports:templates.nameGu')} error={err('nameGu')}><Input lang="gu" value={d.nameGu} onChange={(e) => setD({ ...d, nameGu: e.target.value })} /></Field>
          <Field label={t('reports:templates.description')} className="sm:col-span-2"><Textarea rows={2} value={d.description} onChange={(e) => setD({ ...d, description: e.target.value })} /></Field>
        </div>
        <div>
          <h3 className="mb-2 text-sm font-semibold text-slate-800">{t('reports:templates.lines')}</h3>
          {err('lines') && <Alert tone="error">{t(err('lines')!.message, err('lines')!.params ?? {})}</Alert>}
          <ol className="space-y-3">
            {d.lines.map((l, i) => (
              <li key={i} className="rounded-md border border-slate-200 p-3">
                <div className="grid gap-2 sm:grid-cols-4">
                  <Field label={t('reports:templates.key')} required error={err(`lines.${i}.key`)}>
                    <Input value={l.key} onChange={(e) => setLine(i, { key: e.target.value.toUpperCase() })} />
                  </Field>
                  <Field label={t('reports:templates.type')} error={err(`lines.${i}.type`)}>
                    <Select value={l.type} onChange={(e) => setLine(i, { type: e.target.value })}>
                      {REPORT_LINE_TYPES.map((x) => <option key={x} value={x}>{t(`reports:templates.types.${x}`)}</option>)}
                    </Select>
                  </Field>
                  <Field label={t('reports:templates.label')} required error={err(`lines.${i}.label`)}><Input value={l.label} onChange={(e) => setLine(i, { label: e.target.value })} /></Field>
                  <Field label={t('reports:templates.labelGu')} error={err(`lines.${i}.labelGu`)}><Input lang="gu" value={l.labelGu} onChange={(e) => setLine(i, { labelGu: e.target.value })} /></Field>
                  {l.type === 'LINE' && <>
                    <Field label={t('reports:templates.side')}>
                      <Select value={l.side} onChange={(e) => setLine(i, { side: e.target.value })}>
                        {REPORT_LINE_SIDES.map((x) => <option key={x} value={x}>{t(`reports:templates.sides.${x}`)}</option>)}
                      </Select>
                    </Field>
                    <Field label={t('reports:templates.groupCodes')} hint={t('reports:templates.codesHint')} error={err(`lines.${i}.groupCodes`)} className="sm:col-span-1">
                      <Input value={l.groupCodes} onChange={(e) => setLine(i, { groupCodes: e.target.value.toUpperCase() })} />
                    </Field>
                    <Field label={t('reports:templates.accountCodes')} error={err(`lines.${i}.accountCodes`)} className="sm:col-span-2">
                      <Input value={l.accountCodes} onChange={(e) => setLine(i, { accountCodes: e.target.value.toUpperCase() })} />
                    </Field>
                  </>}
                  {l.type === 'TOTAL' && (
                    <Field label={t('reports:templates.totalOf')} hint={t('reports:templates.totalHint')} error={err(`lines.${i}.totalOf`)} className="sm:col-span-4">
                      <Input value={l.totalOf} onChange={(e) => setLine(i, { totalOf: e.target.value.toUpperCase() })} />
                    </Field>
                  )}
                </div>
                <div className="mt-2 flex gap-2">
                  <Button variant="ghost" disabled={i === 0} onClick={() => move(i, -1)}>{t('reports:templates.moveUp')}</Button>
                  <Button variant="ghost" disabled={i === d.lines.length - 1} onClick={() => move(i, 1)}>{t('reports:templates.moveDown')}</Button>
                  <Button variant="ghost" disabled={d.lines.length === 1} onClick={() => setD({ ...d, lines: d.lines.filter((_, k) => k !== i) })}>{t('reports:templates.removeLine')}</Button>
                </div>
              </li>
            ))}
          </ol>
          <Button variant="secondary" className="mt-3" onClick={() => setD({ ...d, lines: [...d.lines, emptyLine()] })}>{t('reports:templates.addLine')}</Button>
        </div>
      </div>
    </Modal>
  );
}
