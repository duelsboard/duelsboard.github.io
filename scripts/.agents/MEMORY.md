# Data pipeline memory

## Decisions
- **Never substitute the author as the opponent**
  - When a duel's second participant cannot be resolved with confidence, the post creates NO duel rather than pairing someone against the author, and it must use the genuine @mention, not one lifted from a quoted post's header. Direct consequence of the "no phantoms" priority; costs some real duels to keep phantoms out.
- **An end post must belong to its duel**
  - End attribution is held here: a concession/draw only ends a duel whose participants include the post's author and that the post plausibly addresses; otherwise an unrelated post sharing one username cross-attributes a win to the wrong duel.

## Caveats
- **XenForo pagination quirks**
  - Page URLs use `/page-N` (a hyphen, not `/page/N`); `page-1` 301-redirects to the bare thread URL (follow redirects); the last page keeps receiving posts so it must be re-scraped and de-duped by post id. A plain custom User-Agent can 404 — send a browser-like one.
  - Over-range `/page-N` clamps to the last page (it re-serves that page's posts rather than 404-ing).
  - The post-body container markup drifts (a plain `<div class="message-body">` later became `<article class="message-body …">`).
- **Forum URL construction**
  - Post permalink = the fixed thread URL + `/post-{postId}`; a member profile = `https://forum.nofap.com/members/.{userId}/` (the empty-slug form 301-redirects to the canonical URL). Deleted accounts have `userId 0` → no profile link.
