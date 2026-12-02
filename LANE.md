# LANE MONO: mono line after a stolen voice (T14, back in 2.0)

Ryan 2026-12-02: yes, fix for 2.0 (E2-skeptic "for Ryan" item 1; BACKLOG 2.0.x line ~101; E2-triage T14 row).
Base: origin/v2-native edbead5c.

## Checklist
- [ ] reproduce in core (unit test): mono instrument, held note stolen by the voice limit, next legato note plays nothing
- [ ] match the web engine (golden oracle) behaviour exactly; fixture for it
- [ ] fix; 117 fixtures byte-identical + new fixture matches web
- [ ] BACKLOG/E2-triage moved back, CONTRACT_CHANGES, gates
