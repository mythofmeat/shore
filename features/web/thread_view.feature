Feature: The thread view
  The web client shows one thread at a time: a top bar that says which thread
  it is, its messages from the oldest to the newest, and the message box under
  them. An archived thread has no message box.

  Rule: The top bar says where the open thread belongs

    Scenario: A thread of a project in a folder
      Given ada has a thread "Roof" in the project "House", which is in the folder "Home"
      When the user opens the thread "Roof"
      Then the top bar has "ada", "Home", "House" and "Roof"
      And "Home" and "House" each lead to their own page
      And "Roof" leads to the dialog that edits the thread

    Scenario: A thread that takes a while to open
      Given the thread "Garden" is open
      When the user opens the thread "Roof"
      Then the top bar names "Roof" at once
      And nothing can be typed in the message box until "Roof" has opened

    Scenario Outline: No character is open
      Given <characters>
      When the user opens the web client
      Then the user is offered <offer> in place of a thread

      Examples:
        | characters                                     | offer                                              |
        | Shore has no characters                        | to make a character and to set up a model provider |
        | Shore has characters, but none of them is open | the characters to choose from                      |

  Rule: The newest message stays in view until the user scrolls up

    Scenario: A reply comes in while the end is in view
      Given the end of the thread "Garden" is in view
      When a reply is written in "Garden"
      Then the view moves with it as it grows

    Scenario: A reply comes in while the user reads further up
      Given the user has scrolled up in the thread "Garden"
      When a reply is written in "Garden"
      Then the view stays where the user is reading
      And "Latest" is offered, which goes to the end

    Scenario: Sending a message goes to the end
      Given the user has scrolled up in the thread "Garden"
      When the user sends a message
      Then the message is in view at the end of the thread

  Rule: Messages count as read once the user has had them in front of them

    Scenario: Opening a thread with unread messages
      Given the thread "Garden" has unread messages
      When the user opens "Garden" in a window that has the focus
      Then its messages are marked as read

    Scenario: A reply that comes in while the user is elsewhere
      Given the thread "Garden" is open and another window has the focus
      When a reply arrives in "Garden"
      Then it stays unread until the user comes back to the window

    Scenario: A reply that comes in while nobody is at the computer
      Given the thread "Garden" is open in the window that has the focus
      And nobody has touched the mouse or the keyboard for 5 seconds
      When a reply arrives in "Garden"
      Then it stays unread until somebody moves the mouse, scrolls or presses a key

    Scenario: A reply that comes in on a phone
      Given the thread "Garden" is open on the screen of the user's phone
      When a reply arrives in "Garden"
      Then it is marked as read

  Rule: A line above the messages of each day says which day it was

    Scenario Outline: How the day is named
      Given the thread "Garden" has a message from <day>
      When the user opens "Garden"
      Then the line above it says <words>

      Examples:
        | day                             | words                    |
        | today                           | "Today"                  |
        | the day before                  | "Yesterday"              |
        | 5 days ago                      | the weekday and the date |
        | 3 months ago, in this same year | the date                 |
        | last year                       | the date with its year   |

  Rule: Messages are shown as the Markdown they are written in

    Scenario: A code block
      Given a message has a block of code with 12 lines
      When the user presses Copy on the block
      Then the code is copied without the numbers that stand before its lines

    Scenario: The browser can't copy
      Given the browser doesn't let a page copy anything
      When the user presses Copy on a block of code or on a message
      Then the user is told so

    Scenario: A picture from elsewhere on the web
      Given ada's reply shows a picture by its address on another website
      When the user looks at the reply
      Then a link to the picture stands in its place, and nothing is loaded from that website

    Scenario: HTML in a message
      When the user looks at a message that has HTML tags in it
      Then a line break tag breaks the line, and every other tag is shown as it was written

  Rule: An archived thread can only be read

    Scenario: Opening an archived thread
      Given the thread "Garden" is archived
      When the user opens "Garden"
      Then a bar in place of the message box says that it can only be read
      And its messages can be copied, and its replies liked or disliked, but none edited or deleted
      And its menu doesn't offer to compact it or to roll it back

    Scenario: Unarchiving the thread that is open
      Given the thread "Garden" is archived and open
      When the user presses Unarchive in the bar
      Then the message box is back

  Rule: The thread of a wake opens with a card about the reminder

    Background:
      Given ada set the reminder "Water the beans" in the thread "Garden" and has woken for it

    Scenario: What the card says
      When the user opens the thread of that wake
      Then it opens with a card that has the note, when ada woke, and when and where the reminder was set
      And the card unfolds to all that ada was sent about it

    Scenario: The card leads back to where the reminder was set
      When the user follows the card's link to "Garden"
      Then "Garden" opens at the last message the user had sent there when the reminder was set
      And if that message has been compacted since, the segment that holds it opens
