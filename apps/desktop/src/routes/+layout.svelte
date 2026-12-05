<script lang="ts">
  import "../lib/tokens.css";
  import "../lib/app.css";
  import { sprite } from "../lib/sprite";
  import { mediaSprite } from "../lib/media/sprite";
</script>

{@html sprite}
{@html mediaSprite}
<slot />
