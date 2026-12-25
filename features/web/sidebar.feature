Feature: The sidebar
  The sidebar of the web client lists the threads of the open character, so
  that the user sees what is new and reaches any thread in one step. The menu
  of a row has what can be done to the thread, project or folder it stands for.

  Background:
    Given the web client is open on the character "ada"

  Rule: A thread is listed once, with pinned threads first and the rest by their last message

    Scenario: The order of the list
      Given ada has these threads:
        | thread  | pinned | last message |
        | Garden  | yes    | 3 days ago   |
        | Taxes   | no     | 2 days ago   |
        | Recipes | no     | an hour ago  |
      When the user looks at the sidebar
      Then "Garden" is under Pinned
      And "Recipes" and then "Taxes" are under Recent

    Scenario: Folders and projects can be pinned as well
      Given the user has pinned the folder "Home", the project "House" and the thread "Garden"
      When the user looks at the sidebar
      Then Pinned lists the folder, then the project, then the thread

    Scenario: Recent folds away
      Given a thread under Recent is unread
      When the user folds Recent
      Then its heading says how many threads are in it and that something is unread
      And Recent stays folded when the client is opened again

  Rule: Clicking a thread's row always opens the thread

    Background:
      Given ada has a thread "Roof" in the project "House", which is in the folder "Home"

    Scenario: The row says where the thread belongs
      When the user looks at the sidebar
      Then the row for "Roof" has the thread's name on one line
      And the line below has the age of its last message and "Home / House"

    Scenario: A click on the project's name in the row
      When the user clicks "Home / House" in the row for "Roof"
      Then the thread "Roof" opens

    Scenario: The project and the folder are opened from the row's menu
      When the user opens the menu of the row for "Roof"
      Then the menu offers to open the project and to open the folder

  Rule: A pinned project or folder can be opened and changed from its row

    Scenario Outline: The row of a pinned project or folder
      Given the user has pinned <what>
      When the user <does> its row
      Then <result>

      Examples:
        | what                | does              | result                                                                  |
        | the project "House" | clicks            | the page of "House" opens                                               |
        | the project "House" | opens the menu of | a thread can be started in it, and it can be edited, moved and archived |
        | the folder "Home"   | clicks            | the projects in "Home" are listed                                       |
        | the folder "Home"   | opens the menu of | a project can be made in it, and it can be renamed and removed          |

  Rule: A row says how long ago something was last said in its thread

    Scenario Outline: The age of a thread
      Given <last message>
      When the user looks at the sidebar
      Then the row for "Garden" says <age>

      Examples:
        | last message                                  | age      |
        | the last message in "Garden" is seconds old   | "now"    |
        | the last message in "Garden" is 5 minutes old | "5m"     |
        | the last message in "Garden" is 3 hours old   | "3h"     |
        | the last message in "Garden" is 2 days old    | "2d"     |
        | the last message in "Garden" is 3 weeks old   | "3w"     |
        | the last message in "Garden" is 2 months old  | its date |
        | "Garden" has no messages                      | "empty"  |

  Rule: A row shows what is happening in its thread

    Scenario Outline: The marks on a row
      Given <state> in the thread "Garden"
      When the user looks at the sidebar
      Then the row for "Garden" <mark>

      Examples:
        | state                                  | mark                                  |
        | there is a reply the user has not read | has an unread dot                     |
        | a reply is being written               | has a spinner that says replying      |
        | older turns are being compacted        | has a spinner that says compacting    |
        | the user has left an unsent message    | shows that there is an unsent message |

    Scenario: The open thread is not unread while the user is looking at it
      Given the thread "Garden" is open and the window has the focus
      When a reply arrives in "Garden"
      Then the row for "Garden" has no unread dot

  Rule: What the user has no need to see is left out

    Scenario: A quiet wake is not listed
      Given ada woke for a reminder and wrote nothing
      When the user looks at the sidebar
      Then the wake's thread is not listed
      And it is on the Activity page

    Scenario: A quiet wake is listed while it is open
      Given ada woke for a reminder and wrote nothing
      When the user opens the wake's thread
      Then the thread has a row in the sidebar until another thread is opened

    Scenario: Hidden and archived threads are counted instead of listed
      Given ada has 2 hidden threads and 5 archived ones, and no archived projects
      When the user looks at the sidebar
      Then none of them is listed
      And there is an entry for Hidden with the number 2 and one for Archived with the number 5

    Scenario: A new reply in a hidden thread still shows
      Given the thread "Garden" is hidden
      When a reply arrives in "Garden"
      Then the entry for Hidden has an unread dot

  Rule: The threads can be grouped by project instead

    Background:
      Given the user has ticked Group by project

    Scenario: Each project's threads are under it
      Given the project "House" has the threads "Roof" and "Taxes"
      When the user looks at the sidebar
      Then "Roof" and "Taxes" are under "House"
      And threads in no project are together under No project

    Scenario: A folded project speaks for its threads
      Given the user has folded the project "House"
      When a reply arrives in its thread "Roof"
      Then the row for "House" has an unread dot and says how many threads are in it

    Scenario: Folding a project from the keyboard
      Given the row for "Roof", a thread in the project "House", has the focus
      When the user presses the left arrow twice
      Then the focus goes to the row for "House", and then the project folds
      And the right arrow unfolds it again

    Scenario: Projects with no thread to show are summed up
      Given 3 projects have no thread to show
      When the user looks at the sidebar
      Then the last row under Projects says "3 more, nothing to open" and opens the Projects page

  Rule: What the character does by itself and its projects are one step away

    Scenario: Projects and Activity above the threads
      When the user looks at the sidebar
      Then Projects and Activity are above the threads, and each opens its page
      And Activity shows whether one of ada's wakes is running

  Rule: The sidebar takes as much room as the user gives it

    Scenario: Changing the width
      When the user drags the edge of the sidebar
      Then the sidebar is as wide as the user left it, within limits, also when Shore is opened again
      And a double click on the edge has it fit the window by itself again

    Scenario: Putting the sidebar away
      When the user collapses the sidebar
      Then the thread has the room, and the top bar offers to open the sidebar
      And the offer has an unread dot while another thread has something new

    Scenario: The sidebar on a phone
      Given the user has opened the sidebar on a phone, where it lies over the thread
      When the user chooses a thread
      Then the thread opens and the sidebar is out of the way

  Rule: The header switches between characters

    Scenario: Another character has something new
      Given the user also has the character "bea"
      When a reply arrives in one of bea's threads
      Then the header has an unread dot
      And the character menu has the number of unread messages beside "bea"

    Scenario: Pinned characters lead the menu
      Given the user has the characters "ada", "bea" and "cal" and has pinned "cal"
      When the user opens the character menu
      Then "cal" is first, set apart from the others

    Scenario: Looking through all characters
      When the user chooses All characters in the character menu
      Then every character is listed, pinned ones first and the others by when they were last active
      And the user can search them by name, open one, and pin or unpin each

    Scenario: Making a character
      When the user chooses New character in the character menu and names it "cal"
      Then "cal" is made and opened
