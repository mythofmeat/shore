Feature: The command palette and the keyboard
  The command palette opens over any page and finds whatever the user types a
  part of. Most of what it offers has a shortcut too. Shortcuts are written here
  for a PC. On a Mac, Command takes the place of Ctrl.

  Background:
    Given the web client is open on the character "ada"

  Rule: The palette opens on what the user is likely to want next

    Scenario: Going back to the thread before
      Given the user opened the thread "Garden" and then the thread "Roof"
      When the user presses Ctrl+K and then Enter
      Then the thread "Garden" is open

    Scenario: Before anything is typed
      When the user opens the palette
      Then the latest threads of every character come first, at most six of them
      And the commands come after them under headings, with the shortcuts they have

  Rule: The palette finds what has every word that was typed

    Scenario Outline: What the palette finds
      When the user types <words> in the palette
      Then the palette has <result>

      Examples:
        | words                                  | result                                    |
        | part of a thread's name or ID          | that thread, whichever character it is of |
        | part of a project's or a folder's name | that project or folder                    |
        | part of a character's name             | that character                            |
        | what a page of the settings is about   | that page                                 |
        | part of a setting's key in the config  | that setting, on the Configuration page   |
        | what a shortcut does                   | that shortcut                             |

    Scenario: Archived threads are left out
      Given ada's thread "Garden" is archived
      When the user types "Garden" in the palette
      Then the thread is not among the results

    Scenario: A command and a thread fit equally well
      Given ada has a thread "Archive", and the thread "Garden" is open
      When the user types "archive" in the palette
      Then the command that archives "Garden" comes before the thread "Archive"

    Scenario Outline: The commands fit the place
      Given the user is <place>
      When the user opens the palette
      Then it offers <commands>

      Examples:
        | place                                | commands                                                            |
        | in a thread that isn't archived      | what can be done to the thread, its model and its last reply        |
        | in an archived thread                | to unarchive it, and neither a new model nor another take           |
        | on the page for a new thread         | to choose the new thread's model, and nothing for the thread before |
        | on the page of a project or a folder | everything in its menu, and nothing for the thread left behind      |

  Rule: What is done often has a key

    Scenario Outline: Shortcuts that work anywhere
      When the user presses <keys>
      Then <result>

      Examples:
        | keys         | result                                             |
        | Ctrl+/       | the message box has the focus                      |
        | Alt+T        | the open thread's row in the sidebar has the focus |
        | Ctrl+Shift+K | the list of characters opens                       |
        | Ctrl+Shift+O | the page for a new thread opens                    |
        | F2           | the dialog that edits the open thread opens        |
        | Alt+P        | the open thread is pinned, or no longer pinned     |
        | Alt+A        | the dialog that archives the open thread opens     |
        | Alt+M        | the dialog that chooses a model opens              |
        | Alt+R        | the last reply is regenerated                      |
        | Ctrl+comma   | the settings open                                  |
        | F1           | the list of shortcuts opens                        |

    Scenario: Going through the threads
      Given the sidebar has "Garden", "Roof" and "Taxes" in this order, and "Garden" is open
      When the user presses Alt+Down 3 times
      Then "Roof", "Taxes" and "Garden" open, one after the other

    Scenario: Going to the next unread thread
      Given the only unread messages are in the hidden thread "Recipes"
      When the user presses Alt+Shift+Down
      Then the thread "Recipes" opens

    Scenario: Acting on a thread from its row
      Given the thread "Garden" is open, and the row for "Roof" in the sidebar has the focus
      When the user presses Alt+P
      Then "Roof" is pinned, and "Garden" is as it was

    Scenario: Typing wins over shortcuts
      Given the user is typing in the message box
      When the user types "?", which opens the list of shortcuts elsewhere
      Then "?" is in the message box, and no list opens

    Scenario: Letters typed outside the message box
      Given nothing that takes typing has the focus, and no message is selected
      When the user types "Hello"
      Then "Hello" is in the message box

  Rule: A message can be selected and used from the keyboard

    Scenario: Selecting a message
      Given no reply is on its way
      When the user presses Esc in the message box
      Then the last message is selected, and K and J go to the one above and the one below
      And Esc goes back to the message box

    Scenario Outline: Keys for the selected message
      Given a reply of ada's that has an earlier response is selected
      When the user presses <key>
      Then <result>

      Examples:
        | key    | result                                         |
        | C      | the reply is copied                            |
        | Q      | the reply is quoted in the message box         |
        | E      | the reply opens for editing                    |
        | Delete | the user is asked whether to delete it         |
        | L      | the reply is liked                             |
        | Left   | the response before is shown                   |
        | O      | what ada did before it answered opens or folds |

  Rule: The user can change the shortcuts, and the change goes with them

    Scenario: Giving a shortcut other keys
      When the user gives New thread the keys Alt+N on the Keyboard shortcuts page
      Then Alt+N opens the page for a new thread, in every browser the user opens Shore in
      And the list of shortcuts and the palette show Alt+N for it

    Scenario: Keys that another shortcut has
      When the user gives New thread the keys Alt+P, which pin a thread
      Then Alt+P opens the page for a new thread
      And the user is told that the shortcut for pinning no longer has them

    Scenario Outline: Keys that can't be given
      When the user gives <keys> to <shortcut>
      Then the user is told why they can't be used, and the shortcut keeps the keys it had

      Examples:
        | keys                         | shortcut                          |
        | Enter                        | any shortcut                      |
        | a letter without Ctrl or Alt | a shortcut in the message box     |
        | Esc                          | a shortcut for a selected message |

    Scenario: Going back to the first keys
      Given the user has changed some of the shortcuts
      When the user chooses Reset all on the Keyboard shortcuts page
      Then every shortcut has the keys it had at first
