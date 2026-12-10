---
title: BiDi Subscriptions on Forwarded Connections
---

Some drivers proxy the BiDi connection of a session to a downstream server, e.g. Chromedriver while a
webview context is active (client -> Appium -> driver -> Chromedriver). Appium forwards the commands and the events of such a connection as
they are, with one exception: `session.subscribe` and `session.unsubscribe` for the events that
Appium itself emits (e.g., `appium:mediaStream.started`, or the device log in `log.entryAdded`).
The downstream server does not know these events, so Appium handles them itself and sends them
through the same connection. Subscriptions with a mix of both kinds are split between the two.

Appium decides by the name of the event:

| Event                                                                                                              | Handled by                       |
| ------------------------------------------------------------------------------------------------------------------ | -------------------------------- |
| `appium:*`, and other events that the driver or a plugin declares outside of the W3C modules                       | Appium                           |
| The events that the driver or a plugin declares in a W3C module, e.g. `log.entryAdded` (or the whole `log` module) | Appium and the downstream server |
| Everything else (e.g., `network.beforeRequestSent`, `goog:cdp.*`)                                                  | The downstream server            |

The examples below show the commands that a client sends, and what Appium does with them.

## Browser events only

```json
{"id": 1, "method": "session.subscribe", "params": {"events": ["network.beforeRequestSent"]}}
```

Nothing here belongs to Appium, so the command goes to the downstream server unchanged, and so does
the response with its subscription ID. `session.unsubscribe` with that ID is forwarded as well.

## Events of Appium only

```json
{"id": 1, "method": "session.subscribe", "params": {"events": ["appium:mediaStream.started"]}}
```

Appium subscribes itself and returns a subscription ID. The downstream server is not involved. The
events arrive on the connection until the client unsubscribes with that ID or closes the connection.

## Both kinds in one command

```json
{"id": 1, "method": "session.subscribe",
 "params": {"events": ["appium:mediaStream.started", "network.beforeRequestSent"]}}
```

Appium subscribes to the first event itself and subscribes to the second one on the downstream server.
The client gets a **single** subscription ID, and both kinds of events arrive:

```json
{"id": 2, "method": "session.unsubscribe", "params": {"subscriptions": ["<the ID>"]}}
```

removes both parts. If the downstream server rejects its part (e.g., because of a misspelled event),
Appium removes its own part again and returns the error of the downstream server, so nothing stays
subscribed.

## Events that both sides emit

```json
{"id": 1, "method": "session.subscribe", "params": {"events": ["log.entryAdded"]}}
```

The driver declares this event, so both sides are subscribed. The entries differ in `params.type`: for example, `syslog` for the device
log of Appium, and `console` for the browser.

## Unsubscribing by event names

```json
{"id": 3, "method": "session.unsubscribe", "params": {"events": ["log.entryAdded"]}}
```

works as well, on both sides. If a shared event was subscribed on one side only, the downstream
server may reject the command. Unsubscribe by ID in that case.

Appium treats an empty `contexts` list as global, just like an omitted list. If `contexts` is
nonempty and the removal targets both Appium and the browser (including a shared event such as
`log.entryAdded`), use subscription IDs. Appium accepts removal by name in that case only after
the downstream server has returned a subscription without an ID on this connection. Appium
forwards browser-only removals to the downstream server, which decides whether to accept them.

## Subscriptions with `contexts`

`contexts` is sent to both sides unchanged, but they interpret it differently:

- The downstream server expects the IDs of its browsing contexts, and rejects the ones it does not know.
- Appium accepts any value, but delivers an event only if the `context` of the event is one of them.
  The events of Appium mostly come with an empty context. The exception is the device log, which
  comes with `NATIVE_APP`.

So `contexts` is useful for browser events only. `appium:mediaStream.started` with `contexts: ["NATIVE_APP"]` is accepted, but never delivers anything. `log.entryAdded` with `["NATIVE_APP"]` is
rejected by the downstream server, and with the ID of a browsing context it only delivers the browser
entries. Do not pass `contexts` to get both kinds of events: subscribe globally instead.

## Good to know

- Appium tracks its own subscription IDs per connection. It forwards unrecognized IDs to the
  downstream server, which determines their scope. A server that shares subscription IDs across
  a browser session can accept an ID created through another connection to that session.
- Appium removes its part of the subscriptions of a connection when the connection closes.
- The events of Appium cover the whole session, so they also reach the other connections that
  subscribed to them. A forwarded connection only receives the events that it has subscribed to itself.
- If a command has a `goog:channel`, the subscription belongs to that channel: its events and the
  response carry the same `goog:channel`, and `session.unsubscribe` with event names only affects the
  subscriptions of its own channel.
- Events of Appium may arrive slightly before the response to the `session.subscribe` that enabled
  them, also for a subscription that is then rejected.
- `session.unsubscribe` removes the downstream part first. If Appium then fails to remove its own part,
  the error is returned although the downstream part is already gone. Send the same command again to
  finish the removal. If the downstream server rejects an ID, Appium returns the error before
  removing its local subscriptions.
- Each connection can retain up to 100 partially completed mixed removals by name and 100 mixed
  ID batches with browser IDs already removed. At either limit, Appium returns `invalid argument`
  for a new removal that needs a slot of that kind. Retrying a pending request can free a slot.
- A connection can have up to 1000 records of subscriptions that Appium forwards untouched to a
  downstream server that returns no subscription IDs (e.g., Chromedriver 133), one for each browsing
  context, channel and set of user contexts. Subscriptions share a record when they have the same
  channel, browsing context, and set of user contexts. The records of closed browsing contexts are
  freed when the limit is reached. A `session.subscribe`
  that would exceed the limit is rejected with `invalid argument` and not forwarded. The limit
  applies until the first subscription ID of the connection is seen, so a first request for more
  than 1000 contexts is rejected even if the server would return IDs. Servers that return IDs are
  not limited by Appium after that.
- If a browsing context of a subscription has been closed, removing the subscription still succeeds
  and removes it in the remaining contexts.
