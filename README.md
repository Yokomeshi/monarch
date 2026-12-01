# monarch
A 3D modeling simulator

## Run it

```bash
npm install
npm run dev
```

## Test it

```bash
npm test            # unit tests
npm run test:e2e    # browser tests (first time: npx playwright install chromium)
```

## Hosted preview

Every push to `main` publishes the app to GitHub Pages at
https://yokomeshi.github.io/monarch/ (see `.github/workflows/preview.yml`).

## Identifying doors and windows (optional)

After **Detect walls**, the app can ask [TypeSafe's Jev model](https://docs.typesafe.ai) what each gap in a wall is: a door, a window or a plain opening. This sends a small image of each gap to TypeSafe.

Jev's API does not accept calls made from a browser, so the dev and preview servers forward them and add your key. To turn it on, create a file named `.env.local` in the project folder (it is not committed):

```
TYPESAFE_API_KEY=your-key-here
```

Then restart `npm run dev`. The key stays on your machine and is never sent to the browser. The hosted preview is a static site with no such server, so this feature works only when the app is run locally or hosted as described below.

## Hosting with door and window identification (Cloudflare Workers)

To use the feature in a hosted copy of the app, host it on Cloudflare. `wrangler.jsonc` tells Cloudflare to serve the built site and to run `worker/index.ts` for the `/jev` address. That script holds your key and forwards requests to Jev, but only for people who know a shared password.

1. In the Cloudflare dashboard, open **Workers & Pages**, create an application, and import this GitHub repository.
2. On the setup screen keep the project name `monarch` (it must match `name` in `wrangler.jsonc`), the build command `npm run build` and the deploy command `npx wrangler deploy`. Deploy.
3. Open the new project's **Settings**, find **Variables and Secrets**, and add two values of type **Secret**:
   - `TYPESAFE_API_KEY`: your TypeSafe key.
   - `APP_PASSWORD`: a long random password that you make up and share.
4. Open the site, run **Detect walls**, press **Identify doors and windows**, and enter the password when asked. The app remembers it in that browser.

These must be the project's runtime **Variables and Secrets**, not the build variables on the setup screen or under the Build settings: the running app cannot read build variables. Until both secrets are set, the button reports that the server is not configured. Anyone with the password can spend your Jev credits, so share it only with people you trust. To revoke access, change `APP_PASSWORD` in Cloudflare's settings.

The GitHub Pages preview keeps working as before, without this feature.

## 3D models from photos (optional)

In the **Furniture** panel, **3D model from a photo…** turns a photo of one object into a 3D model that you place like an imported file. The photo is sent to [fal](https://fal.ai), which runs the Tripo H3.1 image-to-3D model. Each model takes a minute or two and is charged to your fal account (about $0.30 at the time of writing; see the [model's page](https://fal.ai/models/tripo3d/h3.1/image-to-3d)).

The key must stay out of the browser, so the app's own server makes the calls (`worker/fal.ts`). It always runs that one model, whatever the browser asks for.

- **Locally:** add `FAL_KEY=your-key-here` to `.env.local` and restart `npm run dev`. Create a key at [fal API keys](https://fal.ai/dashboard/keys).
- **Hosted on Cloudflare:** add a third **Secret**, `FAL_KEY`, next to the two above. The same `APP_PASSWORD` protects it, and anyone with the password can spend your fal credits.

The GitHub Pages preview has no server, so the button reports an error there.

## Chat (work in progress)

`/chat.html` is a chat-first version of Monarch. You describe a room and Claude writes the three.js code that draws it in the viewport beside the chat, looks at a screenshot of its own result, and fixes mistakes. The code runs in a sandboxed iframe that cannot reach the app or the password.

- **Locally:** add `ANTHROPIC_API_KEY=your-key-here` to `.env.local` and restart `npm run dev`, then open `/chat.html`.
- **Hosted on Cloudflare:** add a **Secret**, `ANTHROPIC_API_KEY`. The same `APP_PASSWORD` protects it, and anyone with the password can spend your Anthropic credits.

Two things in the chat cost money on your fal account, using the same `FAL_KEY` and password as the photo-to-3D feature above:

- **3D model from a photo:** about $0.30 each.
- **Photoreal render** (`render_photoreal`): about $0.08 each with Nano Banana 2 (`worker/render.ts`). The chat stops at two renders per message.

### Floor plans in the chat

Attach a floor plan image and say how big it is ("it is 10 m wide"). Claude calls `read_floor_plan`, which finds the walls and the gaps in them (doors, windows, plain openings) with the same detection as the editor's **Detect walls**, then builds them in 3D. You see the plan with each wall numbered in orange and each opening in blue, so you can check what was found.

It works on clean plans with solid, dark, straight walls. It misses hollow (double-line), hatched and diagonal walls, and says so when it finds none. It needs one real length, the whole plan's outer width or depth, to give sizes. Claude decides from the picture whether each opening is a door or a window, so check those.

### Looking around inside a room

Ask Claude to look from inside a room ("show me the living room from the door"). It puts the camera at eye level (1.6 m) with `set_camera`, without rebuilding the scene, and a photoreal render then shows exactly what that camera sees. Drag in the viewport to look around from where the camera stands, scroll to zoom, and double-click to go back to the view of the whole scene.

### Making the 3D scene look like the render

After a photoreal render, ask Claude to match the 3D scene to it. It calls `compare_look` (the render and the 3D scene side by side from the same camera, one picture, free) and then `set_material` to change colours, shine and the floor (planks or tiles) toward the render. The comparison picture is shown in the chat. Only looks change: `set_material` cannot move or resize anything, because the render drifts and the 3D scene is the measured truth. Looks stay when the scene is redrawn, so later views share one look. Keep the camera where the render was taken, or the two halves will not line up.

### Furniture, doors and windows from a plan

`read_floor_plan` also finds furniture drawn as plain rectangles (a bed, a table, a sofa as thin outlines inside the rooms). They show in green on the picture, and Claude gets each one's middle and size in metres, then decides what it is from its size and any label, and builds it. It does not find furniture drawn as icons, curves or hatching, or furniture touching a wall.

In the 3D scene, `walls()` draws a closed door leaf in a door, glass in a frame in a window, and nothing in a plain doorway (`kind: 'opening'`). The leaves and the glass can be recoloured with `set_material` on `doors` and `windows`.

## The assistant in the editor

The **Assistant** button (top left of the 3D view) opens a chat that edits the same model you edit by hand. Ask for a room, a wall moved, walls painted, a door, a sofa of a given size, or attach a floor plan or photos of the place. Whatever it changes shows up in the editor's own panels: select it to adjust it, or press Undo. Ask for a realistic picture and it renders the current 3D view through fal (about $0.08).

It needs `ANTHROPIC_API_KEY`, and `FAL_KEY` for renders, set as described above. `/chat.html` is the earlier experiment, where Claude draws a scene from code. Its scenes cannot be edited by hand.
