import { render_hot } from "gpuix-svelte";

render_hot(new URL("./App.svelte", import.meta.url), {
  title: "highwire v0.1",
  width: 640,
  height: 480,
});
