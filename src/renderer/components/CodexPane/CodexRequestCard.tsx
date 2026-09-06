import { useState } from 'react';
import type { CodexGuiResponse, CodexGuiStoredRequest } from '@shared/codex-gui';

interface Props {
  request: CodexGuiStoredRequest;
  onRespond(response: CodexGuiResponse): void | Promise<void>;
}

const commandActions = [
  { label: 'Allow once', decision: 'accept' },
  { label: 'Allow for session', decision: 'acceptForSession' },
  { label: 'Decline', decision: 'decline' },
] as const;

const permissionActions = [
  { label: 'Allow once', decision: 'turn' },
  { label: 'Allow for session', decision: 'session' },
  { label: 'Decline', decision: 'decline' },
] as const;

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as UnknownRecord
    : {};
}

export default function CodexRequestCard({ request, onRespond }: Props) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const [form, setForm] = useState<Record<string, unknown>>({});
  const disabled = request.resolved || pending;

  async function respond(response: CodexGuiResponse) {
    if (disabled) return;
    setPending(true);
    setError(null);
    try {
      await onRespond(response);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
    }
  }

  function actionButton(label: string, response: CodexGuiResponse, emphasis = false) {
    return (
      <button
        key={label}
        type="button"
        disabled={disabled}
        onClick={() => void respond(response)}
        className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
          emphasis ? 'bg-accent/20 text-accent hover:bg-accent/30' : 'bg-surface-3 text-zinc-400 hover:text-white'
        }`}
      >
        {label}
      </button>
    );
  }

  function card(title: string, body: React.ReactNode, actions: React.ReactNode) {
    return (
      <div className="my-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-xs">
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="font-medium text-amber-300">{title}</div>
          {request.resolved && <span className="text-zinc-500">Resolved</span>}
          {pending && <span className="text-zinc-500">Sending…</span>}
        </div>
        <div className="space-y-2 text-zinc-400">{body}</div>
        <div className="mt-3 flex flex-wrap gap-2">{actions}</div>
        {error && <div className="mt-2 break-words text-red-400">{error}</div>}
      </div>
    );
  }

  if (request.kind === 'command-approval') {
    return card(
      'Command approval',
      <>
        {request.command && <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded bg-surface-2 p-2 font-mono">{request.command}</pre>}
        {request.cwd && <div className="break-all text-zinc-600">{request.cwd}</div>}
        {request.reason && <div>{request.reason}</div>}
      </>,
      commandActions.map((action, index) => actionButton(action.label, {
        kind: 'command-approval', requestId: request.requestId, decision: action.decision,
      }, index === 0)),
    );
  }

  if (request.kind === 'file-approval') {
    return card(
      'File change approval',
      <>
        {request.grantRoot && <div className="break-all font-mono">{request.grantRoot}</div>}
        {request.reason && <div>{request.reason}</div>}
      </>,
      commandActions.map((action, index) => actionButton(action.label, {
        kind: 'file-approval', requestId: request.requestId, decision: action.decision,
      }, index === 0)),
    );
  }

  if (request.kind === 'permission-approval') {
    return card(
      'Permission approval',
      <>
        <div className="break-all text-zinc-600">{request.cwd}</div>
        {request.reason && <div>{request.reason}</div>}
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded bg-surface-2 p-2 font-mono">
          {JSON.stringify(request.permissions, null, 2)}
        </pre>
      </>,
      permissionActions.map((action, index) => actionButton(action.label, {
        kind: 'permission-approval', requestId: request.requestId, decision: action.decision,
      }, index === 0)),
    );
  }

  if (request.kind === 'user-input') {
    const complete = request.questions.every((question) => (answers[question.id]?.length ?? 0) > 0);
    const body = request.questions.map((question) => (
      <fieldset key={question.id} className="space-y-2">
        <legend className="font-medium text-zinc-300">{question.header || question.question}</legend>
        {question.header && <div>{question.question}</div>}
        {question.options?.map((option) => (
          <label key={option.label} className="flex cursor-pointer items-start gap-2 rounded bg-surface-2 px-2 py-1.5">
            <input
              type="radio"
              name={`${request.requestId}-${question.id}`}
              disabled={disabled}
              checked={answers[question.id]?.[0] === option.label}
              onChange={() => setAnswers((current) => ({ ...current, [question.id]: [option.label] }))}
            />
            <span><span className="text-zinc-300">{option.label}</span>{option.description && ` — ${option.description}`}</span>
          </label>
        ))}
        {(!question.options || question.isOther) && (
          <input
            type={question.isSecret ? 'password' : 'text'}
            disabled={disabled}
            value={answers[question.id]?.[0] ?? ''}
            onChange={(event) => setAnswers((current) => ({ ...current, [question.id]: [event.target.value] }))}
            className="w-full rounded-md border border-border bg-surface-2 px-2.5 py-2 text-zinc-200 outline-none focus:border-accent/50"
          />
        )}
      </fieldset>
    ));
    return card(
      'Codex needs input',
      body,
      <button
        type="button"
        disabled={disabled || !complete}
        onClick={() => void respond({ kind: 'user-input', requestId: request.requestId, answers })}
        className="rounded-md bg-accent/20 px-2.5 py-1.5 font-medium text-accent disabled:cursor-not-allowed disabled:opacity-40"
      >
        Submit
      </button>,
    );
  }

  if (request.mode === 'url') {
    return card(
      `Request from ${request.serverName || 'MCP server'}`,
      <>
        <div>{request.message}</div>
        {request.url && <div className="break-all text-zinc-600">{request.url}</div>}
      </>,
      <>
        <button
          type="button"
          disabled={disabled || !request.url}
          onClick={() => request.url && void window.mekan.shell.openExternal(request.url)}
          className="rounded-md bg-surface-3 px-2.5 py-1.5 font-medium text-zinc-300 disabled:opacity-40"
        >
          Open link
        </button>
        {actionButton('Done', { kind: 'mcp-elicitation', requestId: request.requestId, action: 'accept', content: null }, true)}
        {actionButton('Decline', { kind: 'mcp-elicitation', requestId: request.requestId, action: 'decline', content: null })}
        {actionButton('Cancel', { kind: 'mcp-elicitation', requestId: request.requestId, action: 'cancel', content: null })}
      </>,
    );
  }

  const schema = asRecord(request.schema);
  const properties = asRecord(schema.properties);
  const fields = Object.entries(properties).map(([name, rawField]) => {
    const field = asRecord(rawField);
    const label = typeof field.title === 'string' ? field.title : name;
    const enumValues = Array.isArray(field.enum) ? field.enum.filter((value): value is string => typeof value === 'string') : [];
    if (enumValues.length > 0) {
      return (
        <label key={name} className="block space-y-1">
          <span>{label}</span>
          <select
            disabled={disabled}
            value={typeof form[name] === 'string' ? form[name] as string : ''}
            onChange={(event) => setForm((current) => ({ ...current, [name]: event.target.value }))}
            className="w-full rounded-md border border-border bg-surface-2 px-2.5 py-2 text-zinc-200"
          >
            <option value="">Select…</option>
            {enumValues.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
      );
    }
    if (field.type === 'boolean') {
      return (
        <label key={name} className="flex items-center gap-2">
          <input
            type="checkbox"
            disabled={disabled}
            checked={form[name] === true}
            onChange={(event) => setForm((current) => ({ ...current, [name]: event.target.checked }))}
          />
          <span>{label}</span>
        </label>
      );
    }
    return (
      <label key={name} className="block space-y-1">
        <span>{label}</span>
        <input
          type={field.type === 'number' || field.type === 'integer' ? 'number' : 'text'}
          disabled={disabled}
          value={typeof form[name] === 'string' || typeof form[name] === 'number' ? String(form[name]) : ''}
          onChange={(event) => setForm((current) => ({
            ...current,
            [name]: field.type === 'number' || field.type === 'integer'
              ? Number(event.target.value)
              : event.target.value,
          }))}
          className="w-full rounded-md border border-border bg-surface-2 px-2.5 py-2 text-zinc-200"
        />
      </label>
    );
  });

  return card(
    `Request from ${request.serverName || 'MCP server'}`,
    <><div>{request.message}</div>{fields}</>,
    <>
      {actionButton('Submit', {
        kind: 'mcp-elicitation', requestId: request.requestId, action: 'accept', content: form,
      }, true)}
      {actionButton('Decline', {
        kind: 'mcp-elicitation', requestId: request.requestId, action: 'decline', content: null,
      })}
      {actionButton('Cancel', {
        kind: 'mcp-elicitation', requestId: request.requestId, action: 'cancel', content: null,
      })}
    </>,
  );
}
