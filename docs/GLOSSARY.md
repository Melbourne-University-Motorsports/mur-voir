# Glossary

These words have one meaning in code review, issues and docs. See [ARCHITECTURE.md](ARCHITECTURE.md) for where each thing lives.

## Data

**Log.** The in-memory store of fields loaded from files or a live source.

**Field.** One named, typed time series in the log.

**Key.** The string that names a field, such as `/vehicles/mur27/can0/inv_motorposition/inv_motorspeedrpm` from the live backend or `INVERTER/INV_MotorSpeedRPM` from a candump or MF4 file. Layouts save keys.

**Signal.** A value defined by a DBC or by the live backend's catalogue. A field is what a signal becomes once it is in the log. Its DBC signal name is kept in the field's metadata when known.

**Source.** A live feed such as MUR Telemetry, 900 MHz radio or MQTT, or a file importer. In a tab's controls, a "source" is also one field assigned to that tab, held in a **source list**.

**Importer.** The worker that decodes one file format into the log.

**DBC.** A file that describes how CAN frames decode into signals. The bundled copies come from mur-msgs.

**Fault.** A DBC-defined bad state, decoded from an enum or bit field. It can alert without any tile.

## Time and connection

**Run.** One recording in the MUR run archive, identified by vehicle and run name.

**Session.** The period when a window uses a live source. It includes temporary link outages.

**Session time.** Seconds on the time axis for live MUR data, measured from an epoch set for each segment.

**Segment.** A stretch of a live session with a continuous clock. If the backend's time rewinds, a new segment starts with a new log. The live status calls these runs (`runCount`, `viewedRun`). In docs, say segment.

**Live edge.** The current time at the right end of the live timeline. It can advance between samples. A view **locked** to it follows new data. Scrubbing back leaves it, and "Go live" returns. While the car video plays and its lock is on, the live edge is the capture time of the frame on screen, so data runs about a second behind the newest samples.

**Capture time.** When the car camera took a frame, in Unix nanoseconds on the car Pi's clock (the clock that stamps CAN samples). The video relay writes it into every frame as an SEI message.

**Replay.** Connected, but looking at a time behind the live edge.

**Stale.** A connection or field that has data, none of it recent. **Offline** means there is no link, or the producer is gone. **No car data** means the backend is connected without fresh data from the car.

**Gap.** A stretch of missing samples. Numeric graphs can draw a dotted bridge over it.

## Views

**Hub.** The main window, which owns the log, sources, sidebar, tabs and timeline.

**Tab.** One view in the hub, with a type, a title, a controller and a renderer.

**Controller.** The hub-side half of a tab. It holds settings and builds a **command**.

**Renderer.** The drawing half of a tab. It takes a command.

**Satellite.** A pop-out window that shows one tab's renderer. Desktop only.

**Layout.** The saved sidebar and tabs, including each tab's fields and settings. **Default layout** means the bundled Track Day layout.

**Trackside.** The tab type with large readout tiles, an optional graph and critical limits, which reads at the live edge or at the end of an open log.

**Tile.** One field's readout on Trackside.

**Critical limit.** A user-set low or high bound on a field. An available numeric reading outside the bound raises an alarm. Stale or offline live readings can still be shown without raising an alarm.

**Lite.** The browser build. **Hosted Lite** is the team's deployment of it. **Desktop** is the Electron app. **Phone layout** is the hub at 767 px wide or less.

**Stock.** The look or behaviour inherited from AdvantageScope. The **Standard** colour scheme is stock. **Outdoor** is the opt-in scheme for sunlight.

## Laps

**Lap setup.** The fields, vehicle values, Event and gates that lap analysis uses.

**Event.** The competition event type, such as skidpad or endurance, which sets how laps are found.

**Gate.** A line on the track. The start/finish line and sector splits are gates.

**Lap reference.** The lap that other laps are compared against, for delta time.

**Overlay.** A lap chosen to be drawn beside the reference.

**Stint.** A numbered group of consecutive laps. In endurance, a stop starts a new one.
