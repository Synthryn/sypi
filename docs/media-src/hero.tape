Output "../public/media/hero.gif"
Output "../public/media/hero.mp4"
Source "common.tape"

Hide
Type "cd ~/acme-api && clear && sypi --fixture tools --fixture-approval manual"
Enter
Wait+Screen /Add a greeting/
Show
Wait+Screen /Allow once/
Sleep 4s
Screenshot "../public/media/hero.png"
Alt+o
Wait+Screen /test 0400/
Sleep 4s
