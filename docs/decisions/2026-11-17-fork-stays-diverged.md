# The fork stays diverged from upstream

Decided 2026-11-17. No single PR implements it. The fork point is AdvantageScope `92c47d94`.

**Context.** mur-voir has its own log field, live retention and lap code. Most new upstream commits were FRC-only, and a full merge conflicted in seven files.

**Decision.** No routine upstream merges. Cherry-pick one upstream change only when it fixes a problem MUR has.

**Consequences.** FRC code can be removed (#63). Open pull requests against `Melbourne-University-Motorsports/mur-voir`, base `mur-voir/main`, never against AdvantageScope. Files inherited from upstream keep their Littleton Robotics header.
