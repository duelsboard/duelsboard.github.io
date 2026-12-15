# Data pipeline memory

## Terms
- **Incremental scrape**: fetch only pages past the cursor, but always re-fetch the last known page because it is still filling.
- **refEpoch**: the board's latest-post timestamp; used only for today-anchored user **activity**, never for a duel's **duel window**.
- **End attribution**: the rule that a post can end a duel only if its author is one of that duel's participants.
- **isCheckIn**: the pattern classifier deciding whether a post is a **check-in**; routes check-ins to the matching duel.

## Decisions
- **Never substitute the author as the opponent**
  - When a duel's second participant cannot be resolved with confidence, the post creates NO duel rather than pairing someone against the author, and it must use the genuine @mention, not one lifted from a quoted post's header. Direct consequence of the "no phantoms" priority; costs some real duels to keep phantoms out.
- **An end post must belong to its duel**
  - A concession/draw only ends a duel whose participants include the post's author and that the post plausibly addresses; otherwise an unrelated post sharing one username cross-attributes a win to the wrong duel.

## Caveats
- **XenForo pagination quirks**
  - Page URLs use `/page-N` (a hyphen, not `/page/N`); `page-1` 301-redirects to the bare thread URL (follow redirects); the last page keeps receiving posts so it must be re-scraped and de-duped by post id. A plain custom User-Agent can 404 — send a browser-like one.
- **Forum URL construction**
  - Post permalink = the fixed thread URL + `/post-{postId}`; a member profile = `https://forum.nofap.com/members/.{userId}/` (the empty-slug form 301-redirects to the canonical URL). Deleted accounts have `userId 0` → no profile link.
