Output "../public/media/modes.gif"
Source "common.tape"

Hide
Type "cd ~/acme-api && clear && sypi --fixture polish"
Enter
Wait+Screen /Run the type check/
Show
Sleep 1.5s
Type "/theme paper"
Sleep 500ms
Enter
Sleep 2.5s
Screenshot "../public/media/theme-paper.png"
Type "/ui"
Sleep 800ms
Enter
Sleep 3s
Screenshot "../public/media/modes.png"
Sleep 500ms
