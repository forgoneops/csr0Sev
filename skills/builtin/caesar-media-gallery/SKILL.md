---
name: caesar-media-gallery
description: "Use when working with Caesar Media: planning a video story from a script, previewing it, queueing a render (running needs host wiring), or checking a produced file. Also when the operator says media, render, story or video."
---

# Caesar Media

Module `caesar-media` (`modules/caesar-media/`). It turns a script into a video story: shots with one character, narration, captions, a preview and a render queue. Rendering and credential generation need host wiring: the shipped shell supplies neither an executor nor an artifact verifier. It is off until the owner turns it on; otherwise the API answers 503 `module_disabled`. Check with `GET /api/modules`.

## API (`core/shell-screen/src/slice8-api.ts`)
- `GET /api/media`: module status and the render queue.
- `POST /api/media/preview {title, script, character}`: returns a `plan` and a `preview`. A bad script is 422.
- `POST /api/media/enqueue {plan, previewHash}`: queues the plan. The hash must match the preview the owner saw.
- `POST /api/media/run`: runs the next job. With no executor wired (the shipped default) it answers 503 `not_connected`; report it, do not fake a result.
- `POST /api/media/jobs/:id/cancel`.
The shell's media controls are in `core/shell-screen/src/slice6-ui.ts`; the renderer is `modules/caesar-media/src/ffmpeg-executor.ts`.

## Rules
- Preview first, queue second. Never enqueue a plan the owner has not previewed.
- Source files stay intact. Read-only sources stay read-only; write output to the job's output path, never over an input.
- Keep it light: no continuous polling.
- Own art only. Shipped theme art is in `themes/neo-roma/art/`; do not copy someone else's picture.

## Checking a result
1. Read the job result from `GET /api/media` and note the output path.
2. Verify the file itself, not the API response: it exists, the size is plausible, and for video check the container, duration and that it plays in a local viewer. For images, check the real pixel dimensions.
3. If you cannot play or view it, say so explicitly.
4. Report the output path and job result. Say clearly that a local render is not published or shared.

## UI checks
Check the media panel at 1440, 768 and 375 px, with motion off or reduced, that no control collides with the live bar or the chat panel, and that every action works by touch.
