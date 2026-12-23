import { useState } from "react";
import { CalendarDays, ExternalLink, LoaderCircle, MapPin, RefreshCw, Settings, Video } from "lucide-react";

import { EmptyState } from "@/components/common/EmptyState";
import { Panel } from "@/components/common/Panel";
import { Button } from "@/components/ui/button";
import { calendarEventOpenUrl, calendarEventTimeLabel, calendarWarnings, sortCalendarEvents } from "@/lib/calendar";

export function InboxCalendar({ calendar, hasAccounts, onReconnect, onShowSettings }) {
  return (
    <aside className="min-w-0" aria-label="Calendar">
      <Panel title="Today's meetings" icon={CalendarDays}>
        <TodayMeetings
          events={calendar.events}
          syncRuns={calendar.syncRuns}
          isSyncing={calendar.isSyncing}
          hasAccounts={hasAccounts}
          onRefresh={calendar.refresh}
          onReconnect={onReconnect}
          onShowSettings={onShowSettings}
        />
      </Panel>
    </aside>
  );
}

function TodayMeetings({ events, syncRuns, isSyncing, hasAccounts, onRefresh, onReconnect, onShowSettings }) {
  const [reconnectingAccountId, setReconnectingAccountId] = useState(null);
  const [reconnectError, setReconnectError] = useState("");
  const warnings = calendarWarnings(syncRuns);
  const sorted = sortCalendarEvents(events);

  async function reconnect(accountId) {
    setReconnectingAccountId(accountId);
    setReconnectError("");
    try {
      await onReconnect(accountId);
    } catch (error) {
      setReconnectError(error?.message || String(error));
    } finally {
      setReconnectingAccountId(null);
    }
  }

  if (!hasAccounts) {
    return (
      <div className="grid gap-3">
        <EmptyState text="Connect a calendar to see today's meetings." />
        <Button type="button" variant="outline" className="w-full" onClick={onShowSettings}>
          <Settings />
          Calendar settings
        </Button>
      </div>
    );
  }

  return (
    <div className="grid gap-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          {isSyncing ? "Syncing calendars…" : `${sorted.length} event${sorted.length === 1 ? "" : "s"}`}
        </p>
        <Button type="button" size="icon-sm" variant="ghost" title={isSyncing ? "Syncing calendars" : "Refresh today's meetings"} aria-label={isSyncing ? "Syncing calendars" : "Refresh today's meetings"} aria-busy={isSyncing} disabled={isSyncing} onClick={onRefresh}>
          {isSyncing ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <RefreshCw aria-hidden="true" />}
        </Button>
      </div>
      {warnings.map((warning) => (
        <div key={`${warning.accountId}:${warning.collectionId}:${warning.message}`} className="flex items-start justify-between gap-2">
          <p className="min-w-0 text-xs text-destructive">{warning.message}</p>
          {warning.reconnectable && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={Boolean(reconnectingAccountId)}
              onClick={() => reconnect(warning.accountId)}
            >
              {reconnectingAccountId === warning.accountId && <LoaderCircle className="animate-spin" />}
              {reconnectingAccountId === warning.accountId ? "Reconnecting…" : "Reconnect"}
            </Button>
          )}
        </div>
      ))}
      {reconnectError && <p className="text-xs text-destructive">{reconnectError}</p>}
      {sorted.length === 0 ? <EmptyState text={isSyncing ? "Syncing today's meetings…" : "No events today."} /> : (
        <div className="grid gap-2">
          {sorted.map((event) => {
            const openUrl = calendarEventOpenUrl(event);
            return (
              <div key={event.id} className="grid gap-1 rounded-md border p-3" style={{ borderLeftColor: event.calendarColor || "#64748b", borderLeftWidth: 4 }}>
                <div className="flex min-w-0 items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-muted-foreground">{calendarEventTimeLabel(event)}</p>
                    <p className="mt-0.5 break-words text-sm font-medium select-text cursor-text [overflow-wrap:anywhere]">{event.title}</p>
                  </div>
                  {openUrl && (
                    <Button size="icon-sm" variant="ghost" asChild>
                      <a href={openUrl} target="_blank" rel="noreferrer" title={event.joinUrl ? "Join meeting" : "Open event"} aria-label={event.joinUrl ? "Join meeting" : "Open event"}>
                        {event.joinUrl ? <Video /> : <ExternalLink />}
                      </a>
                    </Button>
                  )}
                </div>
                <p className="truncate text-xs text-muted-foreground">{event.calendarName}</p>
                {event.location && !event.joinUrl && (
                  <p className="flex min-w-0 items-center gap-1 truncate text-xs text-muted-foreground">
                    <MapPin className="size-3 shrink-0" /><span className="truncate">{event.location}</span>
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
