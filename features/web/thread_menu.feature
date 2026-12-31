Feature: A thread's menu
  What can be done to a thread as a whole is offered in one menu, on the thread's
  row in the sidebar and in the top bar of the open thread. The command palette
  offers the same for the open thread, and the same dialogs open from each.

  Background:
    Given the web client is open on the character "ada"

  Rule: The menu offers what the thread's state allows

    Scenario Outline: What is in the menu
      Given the thread "Garden" is <state>
      When the user opens the menu of "Garden"
      Then it offers <actions>

      Examples:
        | state                       | actions                                         |
        | not pinned and not archived | to edit, fork, pin, move, hide and archive it   |
        | pinned                      | to edit, fork, unpin, move, hide and archive it |
        | archived                    | to edit, fork and unarchive it                  |

    Scenario Outline: Ways to open the menu of a row
      When the user <does> the row for "Garden" in the sidebar
      Then the menu of "Garden" opens, and the thread that was open stays open

      Examples:
        | does                                  |
        | presses the button at the end of      |
        | clicks with the right mouse button on |
        | keeps a finger for half a second on   |

    Scenario: The menu of the open thread
      Given the thread "Garden" is open
      When the user opens Thread options in the top bar
      Then it offers the same, after the thread's images, compacting and rolling back

  Rule: What needs more from the user opens a dialog

    Scenario: Choosing Edit thread
      When the user chooses Edit thread in the menu of "Garden"
      Then they can change its name, its model and its effort, and save them together
      And they can have Shore write the name, and open the system prompt

    Scenario: What the character is told in the thread
      When the user opens the system prompt from the dialog that edits "Garden"
      Then its parts are listed, each with its size, and any part that has changed since is marked
      And the user can refresh it, so that the next message is sent with what has changed

    Scenario: Choosing Fork
      When the user forks "Garden" without giving a name
      Then the thread "Garden (fork)" is made and opened

    Scenario: Choosing Move to project
      When the user opens the dialog that moves "Garden"
      Then it offers the projects that aren't archived, no project, and to make a new one
      And it says that a thread in use gets a project's instructions and files after a pause, or when its prompt is refreshed

    Scenario: Choosing Archive
      Given the thread "Garden" is open
      When the user chooses Archive in its menu
      Then the user is told that "Garden" goes to Archived and that Shore goes to another thread
      And they can have ada's searches leave the thread out, and archive it or cancel

  Rule: Pinning and hiding happen at once

    Scenario Outline: A choice that asks nothing
      When the user chooses <choice> in the menu of the row for "Garden"
      Then <result>, and no dialog opens

      Examples:
        | choice            | result                                                                |
        | Pin               | "Garden" is under Pinned                                              |
        | Hide from sidebar | "Garden" leaves the sidebar and the user is told that it is in Hidden |
