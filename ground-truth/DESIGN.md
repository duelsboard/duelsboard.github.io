# Duel Ground-Truth Timeline Viewer — Design Decisions

Design decisions recorded in this document are the user’s design intent for the visualization: what the viewer should express, not how it is implemented.

## Data model

### Stable IDs, flags and refs
Events have stable chronological ids. Flags mark surprising or important events, and refs create explicit links between related events.

### Corpus authority
Forum posts are the ground truth. Annotations and detector output are inputs to reconcile, not the authority.

## Main viewer layout

### Calendar-day slots with orientation override
The viewer uses calendar-day slots in both orientations: vertical mode gives each date a row, horizontal mode gives each date a column. Desktop defaults to horizontal day columns, mobile defaults to vertical day rows, and the user can manually switch.

### Newest-first reversal toggle
The timeline can be reversed so newest events are visually first. Reversal changes the whole visualization, not only the list order.

### Fan-spread same-day events
Events from different duels occupy separate packed tracks. Same-duel events on the same calendar day fan across their track: left-to-right oldest first in vertical mode, top-to-bottom oldest first in horizontal mode.

### Sticky labels clamped to box
Duel headers remain visible while the duel box is visible, but they never detach past the bounds of their own box.

## Navigation and inspection

### Bottom-pinned scrollable event popover
The event popover is anchored to the bottom of the screen, grows upward only as needed, and stays within half the screen height.

### Scroll-then-pulse jump navigation
Navigation scrolls the target event into view. The visual pulse begins only after the scroll settles.

### Chronological popover navigation
Popover navigation is chronological: older and newer events, regardless of newest-on-top sorting.

### Glyph dots, amber flags, refs
Event kinds are distinguished by glyph shapes. Flagged events receive a bright amber ring. Linked events are shown as explicit navigation targets.

## Time structure

### Sticky axes, rounded page rules
Date rulers remain visible along their cross-axis. Page breaks keep their own visual gap. When a page break happens inside one calendar day, the divider rounds to the previous day while event data keeps exact page values. Light/dark theme remains available.

### Lifecycle-bound duel boxes
Duel boxes span the duel’s lifecycle. Active duels remain visually open-ended. A draw is represented as a valid closing outcome when both fighters conceded.

## Calendar-day slot model

### Equal-weight day slots
Each calendar day gets equal visual weight. Vertical mode makes days rows; horizontal mode makes days columns. Busy days do not stretch the timeline.

### Adjacent-slot duel headers
Duel headers do not consume their own day slot. They prefer an adjacent empty slot on the chronological side and otherwise use a stable edge gutter.

### Chronological fan order
Same-duel events inside a day slot are ordered by time: older first, newer last. This holds regardless of newest-first sorting.

### Reversed slot order
Newest-first sorting reverses day slots and duel box extents. Active duels extend toward the newest edge of the view.
