Feature: Using the web client without a mouse or without seeing it
  The web client is made to be used with the keyboard and with a screen reader.
  The focus is where the next key press goes. A dialog or a menu takes the focus
  when it opens, and the focus is never left on something that is gone.

  Rule: The main screens meet WCAG 2.2 at level AA as far as an automatic check can tell

    Scenario Outline: The screens are checked with axe
      Given the web client has the theme <theme>
      When axe checks the main screens, dialogs and menus against WCAG 2.2 level AA
      Then it finds nothing wrong

      Examples:
        | theme      |
        | Shore      |
        | Sodium fog |

  Rule: Dialogs and menus work from the keyboard and give the focus back

    Scenario: A dialog takes the focus and gives it back
      Given the focus is on a button that opens a dialog
      When the user opens the dialog and closes it with Escape
      Then the focus was in the dialog while it was open
      And it is on the button again

    Scenario Outline: A press outside a dialog
      Given a dialog is open in which <state>
      When the user presses outside it
      Then the dialog <what>

      Examples:
        | state                        | what       |
        | nothing has been typed       | closes     |
        | the user has typed something | stays open |

    Scenario Outline: Keys in a menu
      Given a menu is open
      When the user presses <key>
      Then <what>

      Examples:
        | key            | what                                                            |
        | the arrow down | the focus goes to the next item, and from the last to the first |
        | Home or End    | the focus goes to the first or the last item                    |
        | a letter       | the focus goes to the next item that starts with it             |
        | Escape or Tab  | the menu closes and the focus is where it was before            |

  Rule: Lists can be walked with the keyboard

    Scenario: The arrow keys go through a list
      Given the focus is on a thread on the page Archived
      When the user presses the arrow down
      Then the focus is on the next row

    Scenario: The row with the focus goes away
      Given the focus is on the second of three threads on the page Hidden
      When the user shows that thread in the sidebar again
      Then the focus is on the thread that was below it

  Rule: What the web client says in passing reaches a screen reader too

    Scenario: A short message reaches a screen reader
      When Shore tells the user that something is done
      Then a screen reader is given the message as well
      And the message goes by itself, or when the user dismisses it

    Scenario: An error reaches a screen reader as an alert
      When Shore tells the user that something failed
      Then a screen reader is given it as an alert
      And it stays longer than a message that something is done
