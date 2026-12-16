# ascii-reveal

an image that starts as characters and turns into the photo. each cell is drawn as a glyph in its real color, then the cells step down to pixels and the photo appears. built on a canvas, no libraries.

## use it

copy the `src/` folder into your project, then:

```jsx
import AsciiReveal from "./AsciiReveal.jsx";

<AsciiReveal src="/photo.webp" alt="" delay={0.3} />
```

## props

- `src`: image url.
- `alt`: alt text. leave empty for decorative images.
- `delay`: seconds before the reveal starts.
- `gate`: optional shared object (`{ settled, openAt, after }`) to start several images together.
- `className`, `style`: passed to the frame element.

## notes

- the glyph ramp is set in the file (`CHARS`). change it to fit your look.
- on `prefers-reduced-motion` the photo shows at once. a hidden canvas does not run.
- the reveal runs only where the canvas is laid out (`offsetParent` is set), so hidden images cost nothing.

## license

mit
