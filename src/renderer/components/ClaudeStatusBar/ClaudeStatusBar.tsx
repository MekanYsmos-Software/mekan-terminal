import { useEffect } from 'react';
import { useClaudeUsageStore } from '../../stores/claude-usage';
import { useTerminalsStore } from '../../stores/terminals';

function usageColor(pct: number): string {
  if (pct >= 90) return 'text-red-400';
  if (pct >= 70) return 'text-orange-400';
  if (pct >= 50) return 'text-yellow-400';
  return 'text-emerald-400';
}

function formatResetTime(iso: string | null): string | null {
  if (!iso) return null;
  try {
    return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  } catch {
    return null;
  }
}

function formatResetDate(iso: string | null): string | null {
  if (!iso) return null;
  try {
    const d = new Date(iso);
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ', ' + d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  } catch {
    return null;
  }
}

function formatModelName(model: string | null): string {
  if (!model) return 'Claude';
  return model
    .replace(/^claude-/, '')
    .replace(/-(\d+)-(\d+)/, ' $1.$2')
    .replace(/-/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function Sep() {
  return <span className="text-zinc-700 mx-0.5 select-none">|</span>;
}

interface Props {
  terminalId?: string;
  projectId?: string;
}

export default function ClaudeStatusBar({ terminalId, projectId }: Props) {
  const data = useClaudeUsageStore((s) => s.data);
  const fetchUsage = useClaudeUsageStore((s) => s.fetch);
  const claudeContext = useTerminalsStore((s) => {
    if (!projectId || !terminalId) return undefined;
    return (s.terminals[projectId] ?? []).find((t) => t.id === terminalId)?.claudeContext;
  });

  useEffect(() => {
    fetchUsage();
    const interval = setInterval(fetchUsage, 30_000);
    return () => clearInterval(interval);
  }, [fetchUsage]);

  if (!data) return null;

  const fiveReset = formatResetTime(data.fiveHour.resetsAt);
  const sevenReset = formatResetDate(data.sevenDay.resetsAt);

  return (
    <div className="h-8 bg-surface-0/80 border-b border-border/50 px-3 flex items-center gap-0 text-xs flex-shrink-0 font-mono leading-none">
      {/* Model */}
      <span className="text-blue-400 font-medium">{formatModelName(data.model)}</span>
      {claudeContext != null && (
        <>
          <Sep />
          <span className={usageColor(claudeContext)}>{claudeContext}% ctx</span>
        </>
      )}
      <Sep />

      {/* 5h usage */}
      <span className="flex items-center gap-1">
        <span className="text-zinc-500">5h</span>
        <span className={usageColor(data.fiveHour.utilization)}>{data.fiveHour.utilization}%</span>
        {fiveReset && <span className="text-zinc-600">@{fiveReset}</span>}
      </span>
      <Sep />

      {/* 7d usage */}
      <span className="flex items-center gap-1">
        <span className="text-zinc-500">7d</span>
        <span className={usageColor(data.sevenDay.utilization)}>{data.sevenDay.utilization}%</span>
        {sevenReset && <span className="text-zinc-600">@{sevenReset}</span>}
      </span>

      {/* Extra usage */}
      {data.extraUsage.enabled && (
        <>
          <Sep />
          <span className="flex items-center gap-1">
            <span className="text-zinc-500">extra</span>
            {data.extraUsage.usedCredits != null && data.extraUsage.monthlyLimit != null ? (
              <span className={usageColor(data.extraUsage.utilization)}>
                ${(data.extraUsage.usedCredits / 100).toFixed(2)}/${(data.extraUsage.monthlyLimit / 100).toFixed(2)} ({data.extraUsage.utilization}%)
              </span>
            ) : (
              <span className="text-emerald-400">on</span>
            )}
          </span>
        </>
      )}
    </div>
  );
}
