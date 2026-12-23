# Studio performance

## Local production measurements

The baseline was commit `b1a1421`. Both builds used Node 26.14.0 and headless Chromium
159 on the same machine. The fixture had 64 rooms. The room opened by direct link
had eight 1600 × 1066 photos, 64 designs with previews, a completed generation job
and a saved 80,000-point scene. The optimized copy also had stored photo thumbnails.

Each figure is the median of five runs with a warm local server and fresh browser
contexts at 1440 × 1040. Chromium simulated a 3× CPU slowdown, 40 ms latency,
1.6 MB/s download and 0.64 MB/s upload. Transfer sizes use decimal units and
exclude HTTP headers.

| Measurement                    | Baseline | Optimized |
| ------------------------------ | -------: | --------: |
| Initial response bodies        |  7.52 MB |    734 KB |
| JavaScript transferred         |  1.49 MB |    211 KB |
| JavaScript after decompression |  1.49 MB |    765 KB |
| Media transferred              |  2.45 MB |    397 KB |
| Largest contentful paint       | 1,100 ms |    600 ms |
| Studio controls enabled        | 2,486 ms |    622 ms |
| 80 comparison slider updates   |   158 ms |      8 ms |

The first 3D open took 894 ms from clicking **3D room** to the first WebGL draw.
The saved point cloud transfers on demand. An older room without thumbnails can
fetch originals near the filmstrip on its first visit. Compression also depends on
what the server and any upstream proxy already provide. Field timings will vary.

## How to check a change

1. Use two production builds with equivalent copies of an isolated workspace.
   Warm each server once, then use a fresh browser context for each measured load.
   Keep the viewport and throttling fixed since lazy image loading depends on them.
2. Open a room directly. Measure from navigation start to removal of `inert`
   from the signed-in studio. Record the last largest-contentful-paint entry before
   interaction. At network idle, sum `encodedBodySize` across the navigation and
   resource entries. Use `decodedBodySize` to separate JavaScript removed from
   startup from bytes saved by compression.
3. Before opening 3D, check for zero WebGL canvases and zero reconstruction
   requests. Open the saved scene, zoom, switch to Photo, then return. The
   camera should stay in place. Changing a manual room's width should leave
   its wall textures on the GPU.
4. For a repeatable slider workload, open Compare, wait for both images and
   dispatch 80 consecutive input events with values 1 through 80 in one task.
   Check the divider ends at 80%. This measures synchronous handling time.
   It excludes painting and cannot establish real-user interaction latency.

The browser profiles used temporary fixtures and local authentication. They
did not call an image provider or run a reconstruction.

## SQLite writes

A draft changes one room row. A star changes one design row. Sending the
same values again leaves those rows untouched. Previews write their image
and the matching record together. The studio requests only the fields it
needs to confirm these edits. Older clients can still request a complete
room. The [upgrade notes](../README.md#upgrading-an-existing-room-database)
cover first access, backups and rollback.

### Local write measurements

The previous implementation stored the owner's rooms and design history
together in a single JSON object. These measurements compare that code
immediately before the storage change with the per-room and per-design
tables. They include validation, SQLite access and commit on a local disk.
They exclude network time, browser work, image encoding and the autosave
delay.

| Operation in a 64-room workspace |     Previous |  Current |
| -------------------------------- | -----------: | -------: |
| Autosave, median                 |      4.26 ms | 0.080 ms |
| Autosave, 95th percentile        |      6.18 ms | 0.099 ms |
| Attach a design preview, median  |      4.11 ms | 0.067 ms |
| Star a design, median            |      3.54 ms | 0.061 ms |
| WAL growth for 10 growing drafts | 17,427,632 B | 41,232 B |

The selected room had 64 designs and each of the other 63 rooms had 24.
Together they held 1,576 designs and 1.71 MB of metadata. With 128 rooms
and 1,500 designs in the selected room, median autosave time went from
15.37 ms to 0.070 ms. The 10 drafts still added 41,232 bytes to the log.
The amount written can vary with the size of the edited row and the
database page size.

The first picker read, including conversion, took a median of 12.7 ms for
64 rooms and 89 ms for the larger fixture. For 64 rooms, reading both the
picker and selected room immediately after a write went from 1.53 ms to
0.14 ms. Repeating those reads without a write previously benefited from
an in-memory workspace cache. A warm picker read went from 0.005 ms to
0.030 ms and a warm room read went from 0.054 ms to 0.065 ms. The server
no longer retains the owner's full workspace between requests.

### Repeating the write measurements

1. Use a temporary database for each implementation. This run used Node
   26.14.0, SQLite 3.54.1, WAL mode, 4096-byte pages and full synchronous
   commits. Give each room eight photo records and each design a prompt,
   media keys and generation settings. Keep fixture creation outside the
   timed region.
2. Run each action five times to warm up, then time 40 calls individually.
   Grow a brief by one character per save, attach JPEG headers to different
   designs and alternate a single star on and off. The tiny JPEG fixture
   isolates metadata costs. Real previews also write their image bytes.
   Alternate the order of the two builds and take the median of nine runs
   for each statistic.
3. To measure write volume separately, truncate the WAL with a checkpoint,
   temporarily pause automatic checkpoints on the test connection and make
   10 growing edits. Record the WAL file size, checkpoint and restore the
   previous setting. The app keeps its normal checkpoint policy.
4. For first access, put the original JSON object back in a fresh workspace
   and time the first picker read. Use the median of seven trials. For
   after-write reads, time just the picker and room lookup immediately
   after each of 30 distinct edits following three warmups. Check the saved
   content, ordered histories, database integrity and foreign keys.

## Long design histories

The design strip now reserves the full scroll width and mounts the visible tiles,
a buffer on each side and any focused tile with its keyboard neighbours. The
thumbnail dimensions and the gap come from the same CSS at each screen size.
The saved filter keeps the original design numbers.

Compared with `5c9a885`, a direct link to a room with 1,500 designs produced the
following local medians. We used the same browser settings and readiness signal as
the startup profile above. Each of five fresh contexts opened a 64-room fixture with
one photo per room, distinct media and preview keys, one saved design in ten and
a completed job. Tiny PNGs isolated rendering and metadata costs.

| Room open                   | Full strip | Windowed strip |
| --------------------------- | ---------: | -------------: |
| Mounted design thumbnails   |      1,500 |             24 |
| Elements on the page        |     12,804 |            556 |
| Document before compression |   2.716 MB |       1.394 MB |
| Document transferred        |   185.9 KB |       123.4 KB |
| Studio ready                |     562 ms |         488 ms |

The same measurement with 400 designs went from 499 to 444 ms. With 64 designs
it was 441 and 438 ms, a difference too small to draw a conclusion. The room
still carries the design metadata for selection and filtering. The browser test
in `tests/design-history.e2e.ts` covers jumping to the far end, tabbing from
a focused design and selecting an older saved design.

### Loading older design details

The initial room and the studio's generation refresh include full details for
the newest 24 designs. Older entries carry image references, filter state,
dates and labels. Opening a plan, model breakdown or guide for one of those
entries requests the saved detail by room and design ID. The server checks the
signed-in owner. The browser reuses that response across sections and keeps
live edits separate. Opening the image or the comparison needs no detail lookup.
Legacy file paths are preserved. The default generation API still returns the
complete room.

Against `2a81741`, seven alternating runs per build used the same startup
settings with generated image names, JPEG preview paths, short prompts and
generation metadata. With 1,500 designs the document fell from 1,395,466 to
448,261 bytes decoded and from 123,206 to 69,745 bytes transferred. With 400
designs the transfer went from 47,170 to 33,824 bytes. The median time until
controls were enabled changed only slightly, from 520 to 508 ms for 1,500
designs. Pictures in this fixture are placeholders. A first inspection of older
details costs one authenticated round trip and requires connectivity.

## Dense 3D viewing

A synthetic room had three calibrated cameras and 200,000 coloured points on a
wall, a floor and two side walls. Seven fresh Chromium contexts per build used a
1300 × 900 viewport, 3× CPU slowdown, software WebGL and local networking without
throttling. This isolates the viewer from WAN latency and reconstruction time.

| Interaction                               | `d32155a` | Reused surfaces |
| ----------------------------------------- | --------: | --------------: |
| Open 3D to first point draw               |    294 ms |          204 ms |
| First fill to all three textured surfaces |    265 ms |          202 ms |
| Switch to Photo 2                         |    184 ms |            7 ms |
| Switch back to Photo 1                    |    183 ms |            3 ms |
| Restore fill after showing points         |    188 ms |            6 ms |

These are median times from triggering each control to submitting the relevant
WebGL draw calls. They exclude GPU completion and display scanout. To repeat,
record `drawArrays` for the cloud and `drawElements` for the three surfaces.
Switching to a camera outside the current three can require a new projection
and texture upload.

Each camera uses one mesh. Supporting views draw only triangles covered by the
first three rings of depth interpolation. The selected view can draw all 16
rings. Toggling the overlay hides and reuses up to three textures and meshes.
Cameras outside the chosen set are evicted. In an eight-camera stress test,
live photo textures stayed at three and navigating away released every photo
texture and all 41 buffers allocated during the session.

### Caching several 3D rooms

The viewer keeps signed 32-bit coordinates at the original five-decimal
precision and byte colours in the query cache. It selects percentile bounds
on the integers and converts to scene units for centring, camera alignment
and drawing. Each 200,000-point preview keeps 3 MB of sample data. Legacy
JSON scenes and the JSON API still use ordinary arrays.

On Chromium 159 with Metal, 3× CPU slowdown and loopback networking, open
six different 200,000-point scenes using the room picker. Return to Photo
between rooms and revisit the first room. Across seven alternating runs per
version the median combined JS heap and backing storage after the sixth
draw went from 56.8 MiB on `7668762` to 32.8 MiB. This uses
`Runtime.getHeapUsage` after forced garbage collection and excludes GPU
allocations. No revisit downloaded another scene.

Across all 42 initial opens per version, median click-to-draw time fell from
114 to 94 ms. The first room in each run took 116 and 115 ms respectively,
and a cached revisit took 49 ms in both builds. Timings end at draw submission
and include network time. The browser temporarily holds the decompressed
response alongside the decoded arrays when first opening a scene.

### Overlapping photo decoding and surface projection

The reconstructed viewer sends point positions to one worker on the first
**Fill gaps** request. The worker projects the current cameras while the
browser decodes the photos. A newer selection replaces any waiting batch.
Worker startup failures fall back to the same calculation on the main
thread. Both the reconstructed and manual viewers request images in the
same mode as the stage, so the browser can reuse a displayed photo.

To measure the whole draw, use the 200,000-point scene above, a packed
preview and three 1600 × 1200 JPEGs of 314,455 bytes each. Start with the
first photo on stage. After all three meshes draw, insert a WebGL 2 fence,
flush and check it with a zero timeout every 3 ms until signalled. This
includes GPU work and polling delay but excludes display scanout.

These are medians from alternating local Chromium runs at 3× CPU slowdown.
The network profile adds 40 ms latency and limits downloads to 1.6 MB/s.

| First fill through fence completion | Runs per build | `e857d10` | Parallel projection |
| ----------------------------------- | -------------: | --------: | ------------------: |
| Apple M5, Metal, loopback           |              9 |    169 ms |              125 ms |
| Apple M5, Metal, network profile    |              7 |    710 ms |              522 ms |
| SwiftShader, loopback               |              7 |    497 ms |              339 ms |

On the network profile the selected mesh's first draw command moved from
561 to 150 ms. One full photo download was avoided. On Metal loopback, the
same command moved from 96 to 113 ms as nearby photos shared one frame.
The longest main-thread task during fill fell from 65 ms to below the
50 ms reporting threshold on Metal. On SwiftShader the longest task rose
from 219 to 265 ms even though the full scene finished sooner.

### Dense preview storage and transfer

Dense previews with at least 1,024 points can use the versioned point format.
It keeps the five decimal places already returned by the dense exporter and
preserves the camera metadata. Samples outside the exact range or precision
of the format fall back to JSON. Old results are never converted during a
read. The studio opts into the packed response. The original PLY download
and the JSON API are still available.

On a local 200,000-point scene the preview fell from 6,943,531 stored bytes
to 2,126,370. Two batches of eleven alternating single-object trials used
fresh SQLite databases, WAL mode and full synchronous commits. Median write
transaction times went from 14.4 to 3.3 ms and from 15.7 to 4.7 ms.
WAL growth fell from 6,999,912 to 2,150,672 bytes. These numbers isolate the preview. A complete job writes the
original PLY and updates the room in that same transaction.

Compression runs before the write transaction. Total preparation and commit
time went from 30 to 36 ms in one batch and 37 to 46 ms in the other.
The synchronous part of preparation fell from 15–18 ms to about 1 ms. For a repeatable comparison, use a fresh database per sample,
checkpoint before the insert and record the WAL size before closing the
connection. Compare the reconstructed scene with its source and check that
the original PLY is byte-identical.

With the startup profile's network and CPU settings, the compressed scene
transfer fell from 2,917,523 bytes to 2,126,370 bytes. Median time from opening
the 3D view to submitting the first draw went from 2,084 ms to 1,549 ms across
five JSON and seven packed-preview loads. The server yields between 64 KiB
chunks so response scanning can run alongside other requests.

### Preparing a preview from a PLY

The server samples the original binary export directly into the preview.
This avoids growing two 600,000-element JavaScript arrays. A coordinate
outside the packed range requires a second pass over the PLY to produce
complete JSON. The downloadable PLY stays unchanged.

Compared with `4ccbc47`, a local 240,000-vertex PyCOLMAP export sampled to
200,000 points took 5.88 ms before and 3.43 ms after for validation,
sampling and packing. Including the asynchronous level-2 gzip step, medians
were 32.75 and 31.05 ms. These are medians of seven process medians per
version, alternating on Node 26.14.0. Each process timed 21 conversions
after five warm-ups and seven compressed conversions after two warm-ups.
The gzip bytes matched exactly.

A second run measured the change in `v8.getHeapStatistics().total_allocated_bytes`
across each synchronous conversion. Cumulative V8 heap allocation fell from
40.3 to 0.31 MiB. The 3 MB output byte buffer is separate in both versions.
These figures exclude the worker, network and database, and do not measure
peak process memory.

### Wide-angle reconstruction

When the regular matcher cannot align a small set of equally sized photos,
the worker reuses one set of LoFTR features per photo. It still compares every
pair. The depth search excludes areas outside the other camera at every
candidate depth, retaining the full 9 × 9 neighbourhood for candidate pixels.
Up to three pairs run concurrently. The main thread adds their points in order.

These local CPU measurements cover the fallback only. Four synthetic views
of a textured room produced the same 19,944 keypoints and 24,051 matches.
Two matching runs went from 12.7–14.3 seconds to 7.6–8.3 seconds. Depth
estimation on that recovered model went from 4.48 to 1.80 seconds and both
exports contained the same 240,000 points, byte for byte. Reusing features
costs memory during a job. A separate six-photo square batch reached about
5 GiB peak process memory locally.

For six 750 × 500 views of a textured plane spaced 24 degrees apart, median
depth estimation across three runs fell from 12.78 to 1.72 seconds. Across
three 560 × 372 views spaced 18 degrees apart it fell from 1.50 to 0.58
seconds. Overlap, texture and hardware affect these times. The measurements
exclude cloud startup, GPU matching, network time and SQLite writes.

The CPU tests in `scripts/gpu/test_dense.py` check known depth for close
views and for views that only overlap through the middle camera. They run
without a Modal token or a GPU.

## Generated design thumbnails

The server prepares a JPEG up to 320 px across for each generated PNG,
including brush edits and final renders. Sharp loads on the first eligible
image. Decoding runs outside the SQLite transaction, one design at a time.
The job stages the full PNGs and keeps only the small previews until it
publishes the batch. An encoding failure leaves the original available to
the browser's existing preview path.

On the same throttled browser profile, open a room with a placeholder photo
on stage and eight newly generated 1536 × 1024 designs. A loopback provider
returned the same 1,673,794-byte PNG under eight distinct keys. Reset the
preview state before each baseline visit. Across five fresh browser contexts
per build, median time from navigation to all eight strip images decoding
fell from 8.97 s on `68b23d8` to 0.50 s. The strip fetched 85,504 bytes
instead of 13,390,352 and made zero preview uploads instead of eight.
In five more runs per build, selecting the first design immediately after
hydration brought up the full PNG in 1.61 s, down from 6.98 s. All originals
matched the provider's output byte for byte.

The tradeoff is server work at generation time. With this local provider,
warm median time from submission to completion of eight variations increased
from 67 to 217 ms over five runs per build. This includes polling every
20 ms. A separate cold batch of eight 3840 × 2160 PNGs, each 8,415,558
bytes, took 1.34 s versus 0.40 s. Peak sampled server RSS was 369 MiB
versus 339 MiB. These numbers exclude real inference and remote network time.

## Autosaves during photo downloads

The server sends large media in 64 KiB chunks. It yields to other requests
after each chunk and gives a ready download up to 2 MiB at a time. Pausing a
reader releases its turn. The server still checks the signed-in owner, loads
the original SQLite object and preserves private immutable caching.

For a local production test, load four distinct JPEG keys at once. Each held
1,264,107 bytes. Send a changed draft to the same room four milliseconds
later, verify the saved text and compare the downloaded bytes with the source.
Across 21 warm requests per build, median time for that save went from 41.8 ms
on `5cdfb2e` to 2.2 ms. The downloads finished together in 45.9 and 47.8 ms,
respectively. These are API timings and exclude the draft debounce.

In Chromium with 3× CPU slowdown and no network throttle, the first image
decoded in 31 ms before and 38 ms after. All four finished in 82 and 80 ms.
The concurrent browser save went from 51 to 6 ms. These are medians of five
baseline and nine updated runs. On the startup profile's throttled connection
with a draft sent after 65 ms, both builds took about 3.23 seconds for the
images and 49 ms to save across five runs each. Slow connections still spend
most of their time transferring the same original files.

## Multi-photo uploads

With six 4000 × 3000 JPEGs, preparation now runs one photo ahead of the
pending upload. The app still sends one request at a time, keeps the selection
order and stops on the first error. It can prepare one extra photo if a write
fails. It never sends that photo after the failure.

With the startup profile's network and CPU settings, median time from file
selection to the final upload response went from 3,849 ms on `23e7da7` to
3,443 ms. Without network throttling it went from 537 to 487 ms. Each figure
uses five fresh Chromium sessions and a new room per batch. Each 3.6 MiB test
file encoded to 314,455 bytes plus a thumbnail. A separate reload check covered
the original JPEG lens tag, both saved image sizes and partial failure.
