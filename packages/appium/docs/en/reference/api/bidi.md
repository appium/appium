---
title: WebDriver BiDi Protocol
---
<style>
  ul[data-md-component="toc"] .md-nav {
    display: none;
  }
</style>

The following is a list of [W3C WebDriver BiDi protocol](https://w3c.github.io/webdriver-bidi/)
commands supported in Appium.

Unlike other protocols that specify URL endpoints, the WebDriver BiDi protocol specifies commands
sent as a websocket event, that both drivers and clients can emit or listen to.

### bidiStatus

```
session.status
```

> WebDriver BiDi documentation: [session.status](https://w3c.github.io/webdriver-bidi/#command-session-status)

Retrieves the current status of the Appium server.

#### Response

[`GetStatusResult`](./webdriver.md#response_2)

### bidiSubscribe

```
session.subscribe
```

> WebDriver BiDi documentation: [session.subscribe](https://w3c.github.io/webdriver-bidi/#command-session-subscribe)

Subscribes to one or more BiDi events.

#### Parameters

|Name|Description|Type|Default|
|--|--|--|--|
|`contexts?`|Contexts in which to subscribe to the specified events. By default, the global context scope is applied.|string[]|`['']`|
|`events`|Names of events to subscribe to|string[]||

#### Response

`{subscription: string}` — a unique subscription ID that can be passed to `session.unsubscribe`.

#### Limits

A session can have up to 100 subscriptions. Every subscription covers a combination of each of its
events and each of its contexts (an event without contexts counts as one), and all the subscriptions
together, counted one by one, can cover up to 1000 combinations. Lists in the parameters can have up
to 1000 items, and the event names, contexts and subscription IDs can be up to 256 characters long.
A request that exceeds a limit fails with an `invalid argument` error without changing the subscriptions.

Unsubscribing by event names (`events`) removes the matching contexts of those events across all the
subscriptions (an event stays active in the contexts that are not listed), but the IDs of the
subscriptions that have no events left stay valid, so they can still be passed to `session.unsubscribe`.
The oldest such ID expires only when a new subscription needs its slot at the limit of 100 subscriptions.
An unknown or expired ID fails the whole `subscriptions` request, and none of its subscriptions are removed.

### bidiUnsubscribe

```
session.unsubscribe
```

> WebDriver BiDi documentation: [session.unsubscribe](https://w3c.github.io/webdriver-bidi/#command-session-unsubscribe)

Unsubscribes from one or more BiDi events using subscription IDs or event names. Event names can
also be scoped to contexts (legacy parameter). Removing a subscription ID preserves any overlapping
subscriptions.

#### Parameters

|Name|Description|Type|Default|
|--|--|--|--|
|`subscriptions?`|Non-empty list of subscription IDs returned by `session.subscribe`. Cannot be combined with `events` or `contexts`.|string[]||
|`events?`|Non-empty list of event names to unsubscribe from. Required when `subscriptions` is omitted.|string[]||
|`contexts?`|Legacy parameter: contexts in which to unsubscribe from events specified in `events`. By default, the global scope is applied.|string[]|`['']`|

All subscription IDs must be known to the current session. An unknown ID causes an `invalid argument`
error without removing any subscriptions. Subscription IDs are cleared when the session is deleted.

#### Response

`{}`

### Forwarded connections

Some drivers proxy the BiDi connection of a session to an upstream server, e.g. Chromedriver while
a webview context is active. Appium forwards the commands and the events of such a connection as
they are, with one exception: `session.subscribe` and `session.unsubscribe` for the events that
Appium itself emits (e.g., `appium:mediaStream.started`, or the device log in `log.entryAdded`).
The upstream server does not know these events, so Appium handles them itself and sends them
through the same connection. Subscriptions with a mix of both kinds are split between the two.

Appium decides by the name of the event:

|Event|Handled by|
|--|--|
|`appium:*`, and other events that the driver or a plugin declares outside of the W3C modules|Appium|
|The events that the driver or a plugin declares in a W3C module, e.g. `log.entryAdded` (or the whole `log` module)|Appium and the upstream server|
|Everything else (e.g., `network.beforeRequestSent`, `goog:cdp.*`)|The upstream server|

The examples below show the commands that a client sends, and what Appium does with them.

#### Browser events only

```json
{"id": 1, "method": "session.subscribe", "params": {"events": ["network.beforeRequestSent"]}}
```

Nothing here belongs to Appium, so the command goes to the upstream server unchanged, and so does
the response with its subscription ID. `session.unsubscribe` with that ID is forwarded as well.

#### Events of Appium only

```json
{"id": 1, "method": "session.subscribe", "params": {"events": ["appium:mediaStream.started"]}}
```

Appium subscribes itself and returns a subscription ID. The upstream server is not involved. The
events arrive on the connection until the client unsubscribes with that ID or closes the connection.

#### Both kinds in one command

```json
{"id": 1, "method": "session.subscribe",
 "params": {"events": ["appium:mediaStream.started", "network.beforeRequestSent"]}}
```

Appium subscribes to the first event itself and subscribes to the second one on the upstream server.
The client gets a **single** subscription ID, and both kinds of events arrive:

```json
{"id": 2, "method": "session.unsubscribe", "params": {"subscriptions": ["<the ID>"]}}
```

removes both parts. If the upstream server rejects its part (e.g., because of a misspelled event),
Appium removes its own part again and returns the error of the upstream server, so nothing stays
subscribed.

#### Events that both sides emit

```json
{"id": 1, "method": "session.subscribe", "params": {"events": ["log.entryAdded"]}}
```

The driver declares this event, so both sides are subscribed. The entries differ in `params.type`: for example, `syslog` for the device
log of Appium, and `console` for the browser.

#### Unsubscribing by event names

```json
{"id": 3, "method": "session.unsubscribe", "params": {"events": ["log.entryAdded"]}}
```

works as well, on both sides. If a shared event was subscribed on one side only, the upstream
server may reject the command. Unsubscribe by ID in that case.

#### Subscriptions with `contexts`

`contexts` is sent to both sides unchanged, but they interpret it differently:

- The upstream server expects the IDs of its browsing contexts, and rejects the ones it does not know.
- Appium accepts any value, but delivers an event only if the `context` of the event is one of them.
  The events of Appium mostly come with an empty context. The exception is the device log, which
  comes with `NATIVE_APP`.

So `contexts` is useful for browser events only. `appium:mediaStream.started` with `contexts:
["NATIVE_APP"]` is accepted, but never delivers anything. `log.entryAdded` with `["NATIVE_APP"]` is
rejected by the upstream server, and with the ID of a browsing context it only delivers the browser
entries. Do not pass `contexts` to get both kinds of events: subscribe globally instead.

#### Good to know

- A subscription ID is valid on the connection that created it. An ID that was created on another
  connection, or by other means, is passed to the upstream server, which rejects it.
- Appium removes its part of the subscriptions of a connection when the connection closes.
- The events of Appium cover the whole session, so they also reach the other connections that
  subscribed to them.
- Events of Appium may arrive slightly before the response to the `session.subscribe` that enabled
  them, also for a subscription that is then rejected.
- `session.unsubscribe` removes the upstream part first. If Appium then finds one of its IDs unknown,
  the error is returned although the upstream part is already gone.
