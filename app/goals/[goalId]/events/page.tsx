import { notFound } from "next/navigation";
import { isUuid } from "@/lib/api/http";
import { getStore } from "@/lib/store";
import { StoreError } from "@/lib/store/types";

export const dynamic = "force-dynamic";

export default async function EventsPage({
  params,
}: {
  params: Promise<{ goalId: string }>;
}) {
  const { goalId } = await params;
  if (!isUuid(goalId)) notFound();

  let page;
  try {
    page = await getStore().listEvents(goalId, 0, 100);
  } catch (error) {
    if (error instanceof StoreError && error.httpStatus === 404) notFound();
    throw error;
  }

  return (
    <div>
      <p className="small muted">
        Durable event ledger for this Goal Space, ordered by <code>event_seq</code>. Catch-up
        endpoint: <code>GET /api/v1/goals/{goalId}/events?after=&lt;event_seq&gt;&amp;limit=100</code>
        {page.next_cursor === null ? (
          <> — no further events.</>
        ) : (
          <> — next cursor: <code>{page.next_cursor}</code>.</>
        )}
      </p>

      {page.events.length === 0 ? (
        <div className="panel">
          <div className="panel-body">
            <p className="muted">No events recorded for this goal yet.</p>
          </div>
        </div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>seq</th>
                <th>Event type</th>
                <th>Aggregate</th>
                <th>Occurred</th>
                <th>Payload</th>
              </tr>
            </thead>
            <tbody>
              {page.events.map((event) => (
                <tr key={event.event_id}>
                  <td className="num">{event.event_seq}</td>
                  <td>
                    <code>{event.event_type}</code>
                  </td>
                  <td className="small">
                    {event.aggregate_type}
                    <br />
                    <code className="muted">{event.aggregate_id}</code>
                  </td>
                  <td className="small">{event.occurred_at}</td>
                  <td className="small">
                    <details>
                      <summary>data</summary>
                      <pre>{JSON.stringify(event.data, null, 2)}</pre>
                    </details>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="small muted">
        Events are append-only. Payloads carry ids and compact state changes — never document
        contents, tokens or hidden reasoning.
      </p>
    </div>
  );
}
