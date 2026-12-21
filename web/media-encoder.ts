// The video encoder that web/editor/optimize-media.ts loads on the first video upload. The build writes it to
// /studio-modules/v1/media-encoder.js as one self-contained ES module (scripts/build.ts), so it stays out of the app.
export * from "mediabunny";
