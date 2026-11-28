# FRP Bilingual Events — Design Direction

## North star

This is a living bilingual stage programme for CHHS students, families, and teachers. It should feel energetic and accomplished: a record of voices being trained, ideas being tested, and projects becoming public.

## Visual system

- **Ink / `#13213C`** — main text and the auditorium-like background.
- **Paper / `#F7F4EB`** — warm neutral reading surface.
- **Spotlight / `#FFD447`** — primary action and focus color.
- **Signal / `#1DB9A8`** — learning and resource accents.
- **Applause / `#F06478`** — performance and media accents.
- **Mist / `#DDE5F0`** — dividers and secondary surfaces.

Display type uses Fraunces for an expressive programme-poster quality. Body copy uses Noto Sans TC for highly legible Traditional Chinese and English. IBM Plex Mono is reserved for small labels and event metadata.

## Layout and signature

The hero is an asymmetrical stage programme. A continuous sound-wave line passes through the event navigation and event sections, connecting recitation, speech, debate, PBL, competition preparation, and visiting-school experience courses as one learning journey. It is the sole decorative signature; surrounding surfaces stay restrained.

## Interaction

- Links and buttons always expose hover, active, and visible keyboard-focus states.
- Media reserves its aspect ratio before loading.
- Motion is limited to one entrance sequence and small media hover shifts; all motion is removed under `prefers-reduced-motion`.
- The site remains complete when GitHub media loading fails: activity links and clear recovery guidance stay available.

## Responsive behaviour

Desktop uses a split hero and alternating event composition. Below 840px, the programme and events become a single reading column. Touch targets remain at least 44px high and horizontally scrollable navigation receives a visible scrollbar.
