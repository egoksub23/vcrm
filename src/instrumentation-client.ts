// Runs in the browser before the app, and so before the Next.js router.
import { listenBeforeRouter } from "@/lib/navigation/hold-history";

listenBeforeRouter(window);
