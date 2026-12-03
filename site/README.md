# PulseFX SDK docs and demo site (local draft)

Static HTML, CSS and a little JavaScript. Nothing here is published, deployed or pushed.

## Serve it with the sample page

From `.` (or `.`, once this folder is copied there too):

```sh
./run.sh 8735
```

Then open:

- http://localhost:8735/site/
- http://localhost:8735/samples/playground/

`samples/playground/serve.py` maps `/site/` to this folder and leaves `/samples/playground/` unchanged. `/` still redirects to `/samples/playground/`.

## Serve only this folder

```sh
./serve.sh 8790
# http://127.0.0.1:8790/
```

The live-demo iframe looks for `/samples/playground/` on the same origin. On this standalone server that path is missing, and the demo page tells you to use `./run.sh` instead.

## Licence and release

See the draft banner on every page. This is documentation, not a release.
