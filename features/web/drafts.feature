Feature: Drafts
  A draft is what the user has typed and attached but not sent. The web client
  keeps drafts in the browser, one for each thread and one for each page that
  starts a new thread. Each tab has its own, until it is closed for good.

  Background:
    Given the web client is open on the character "ada"

  Rule: What is typed stays with its thread until it is sent or erased

    Scenario Outline: The same tab comes back
      Given the user has typed "Water the beans" in the thread "Garden" and attached a picture
      When the user <comes back>
      Then the words and the picture are in the message box

      Examples:
        | comes back                      |
        | loads the page again            |
        | brings back the tab they closed |

    Scenario: Going to another thread and back
      Given the user has typed "Water the beans" in the thread "Garden"
      And the user has gone to the thread "Roof", where the message box is empty
      When the user goes back to "Garden"
      Then "Water the beans" is in the message box

    Scenario: The draft can't be kept
      Given the browser refuses to store the draft
      When the user types in the message box
      Then the message box says that the draft is not saved
      And the browser asks before the page is closed

  Rule: Each tab has drafts of its own

    Scenario: The same thread in a new tab
      Given the user has typed "Water the beans" in the thread "Garden"
      When the user opens "Garden" in a new tab
      Then the message box of the new tab is empty

    Scenario: A tab that is a copy of another
      Given the user has typed "Water the beans" in the thread "Garden"
      When the user duplicates the tab
      Then the copy has "Water the beans" as well
      And what is typed in one of the two tabs doesn't change the other

  Rule: A message is kept until Shore has it

    Scenario: The page goes before the message has arrived
      Given the user has sent a message with a file
      And the page was closed before Shore had taken the message
      When the web client is open and connected again
      Then the message and its file are back in the draft of the thread they were sent in
      And the user is told that the message was not saved

    Scenario: Shore had the message after all
      Given the user has sent a message
      And the connection was lost before the web client heard that Shore had taken it
      When the web client is connected again
      Then the message is in the thread once, and is not put back in the message box

    Scenario: The user has typed something else since
      Given a message is to be put back in a draft that now has other words
      When it is put back
      Then the message comes first, and the words typed since come after it

    Scenario: More files than a message can have come together
      Given a message with 10 files is to be put back in a draft that has 7 files of its own
      When it is put back
      Then all 17 files are in the draft
      And the user is told that a message can have at most 16 if they send it like that

    Scenario: The tab that sent the message is gone
      Given the user closed a tab before Shore had taken the message sent from it
      When another tab of the web client is connected
      Then that tab puts the message back in its draft

  Rule: Drafts can't fill up the browser

    Scenario: Files in a draft nobody has touched
      Given the draft of "Garden" has words and a file and was last changed 31 days ago
      When the user changes another draft
      Then the file is gone from the draft of "Garden", and its words are kept

    Scenario: A file the browser has no room for
      When the user attaches a file that is too large for the browser to store
      Then the user is told once, and the file stays in the message box
      And the words and the other files are kept with the draft

    Scenario: Many drafts
      Given the browser holds 100 drafts
      When the user begins to type in another thread
      Then the new draft is kept as well, and so are the others
