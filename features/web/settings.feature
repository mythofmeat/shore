Feature: Settings in the web client
  The settings have a page for each subject. Some change how the web client
  looks and works, and Shore keeps those for all of the user's browsers. The
  others change Shore itself: its models, its characters, its providers, its
  config and who is signed in.

  Background:
    Given the web client is open on the character "ada"

  Rule: Each subject has its page, and leaving the settings leads back to where the user was

    Scenario: The pages of the settings
      When the user opens the settings
      Then there are these pages:
        | group    | page               |
        | Chat     | Models             |
        | Chat     | Characters         |
        | Chat     | Appearance         |
        | Chat     | Keyboard shortcuts |
        | Account  | Providers          |
        | Account  | Usage & limits     |
        | Account  | Devices            |
        | Advanced | Configuration      |
        | Advanced | Export & import    |
        | Advanced | Diagnostics        |
      And below them the user can pause Shore and sign out

    Scenario: The settings open on the page last used
      Given the user last had the settings page Devices open
      When the user opens the settings
      Then the page Devices is open

    Scenario: Leaving the settings
      Given the user opened the settings from the page of the project "House"
      And the user has looked at two of the settings pages since
      When the user chooses Back in the settings
      Then the page of "House" is open

  Rule: Shore keeps the user's choices, so they hold in every browser

    Scenario: A choice made in one browser reaches another
      Given the user is signed in from two browsers
      When the user chooses the theme Sodium fog in one of them
      Then the other has that theme as well once its window has the focus

    Scenario: A new browser starts with the user's choices
      Given the user has chosen the theme Sodium fog and large text
      When the user signs in from a browser that has not had Shore open before
      Then the web client has that theme and text size there

    Scenario Outline: Some choices are each browser's own once they are made there
      Given the user has chosen <choice> in two browsers
      When the user changes it in one of them
      Then it stays as it was in the other

      Examples:
        | choice                              |
        | whether replies bring notifications |
        | whether the sidebar is shown        |
        | how wide the sidebar is             |

    Scenario: A choice made while Shore can't be reached
      Given the web client has lost its connection to Shore
      When the user chooses the theme Sodium fog
      Then the web client has that theme at once
      And Shore is given the choice when the connection is back

    Scenario: A choice the browser can't store
      Given the browser refuses to store anything for the web client
      When the user chooses the theme Sodium fog
      Then the web client has that theme
      And the user is told that it will be gone after a reload

  Rule: The user decides how the web client looks and what a thread shows

    Scenario: The themes and text sizes
      When the user opens the settings page Appearance for the first time
      Then the user can choose the theme Shore, Light or Sodium fog, and Shore is chosen
      And the text can be small, default, large or larger, and default is chosen

    Scenario: What a thread shows until the user chooses otherwise
      Given the user has changed nothing on the settings page Appearance
      When the user opens a thread
      Then it shows when each message was written, reasoning, tool calls with their results, and images
      And it shows the notes that Shore added to messages for the model
      And it does not show the model, tokens and timing of each reply

    Scenario Outline: A part of the thread is turned off
      When the user turns off <switch> on the settings page Appearance
      Then no thread shows <part> any more

      Examples:
        | switch                 | part                                       |
        | Timestamps             | the time next to its messages              |
        | Reasoning              | what the model thought before a reply      |
        | Tool calls and results | the tools that were used                   |
        | Inline images          | a picture, in a message or from a tool     |
        | Model notes            | the notes Shore added for the model        |

  Rule: The settings page Models shows which model is used where, and why

    Scenario: The model of the character, the project and the thread
      Given the thread "Garden" is open and is in the project "House"
      When the user opens the settings page Models
      Then it shows the model and effort of ada, of "House" and of "Garden"
      And it says for each whether that is its own choice or comes from another
      And each can be changed there, the model and its effort together

    Scenario: The settings of a model are saved for one character or for all
      Given the settings page Models shows the settings of ada's model
      When the user chooses All characters and saves a temperature
      Then the temperature is saved for all characters, and not as ada's own

  Rule: The settings page Characters changes and deletes characters

    Scenario: A system prompt is saved when the user says so
      When the user types in ada's system prompt on the settings page Characters
      Then nothing changes until the user chooses Save prompt
      And Discard brings back the prompt as it was saved

    Scenario: No character has been chosen yet
      Given this browser has yet to open a character
      When the user opens the settings page Characters
      Then the first character's details and system prompt are there, and can be changed

    Scenario: Changed prompt files that a thread doesn't have yet
      Given ada's prompt file "MEMORY.md" was changed in "Garden", and isn't in that thread's prompt yet
      When the user looks at ada on the settings page Characters
      Then "MEMORY.md" is listed as a pending edit, whichever thread is open

    Scenario: Deleting a character takes its name
      When the user chooses to delete the character "bea" on the settings page Characters
      Then "bea" can't be deleted until the user has typed its name
      And the user can have it exported to a file on the daemon's machine first
