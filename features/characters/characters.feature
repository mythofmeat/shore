Feature: Characters
  A character is a folder of its own in Shore's config folder. It has a
  workspace, where its prompt and its notes are, and its own threads, projects
  and reminders. One Shore can have any number of characters.

  Rule: Every folder in the characters folder is a character

    Scenario: The user makes a character
      When the user runs "shore character new ada"
      Then Shore has a character "ada", with a config folder and an empty workspace
      And ada has one thread, "main"

    Scenario: The user makes a character in the web client
      When the user makes the character "ada" in the web client and types a system prompt for it
      Then the text is saved in the first prompt file of ada's workspace, "SOUL.md" by default
      And the web client opens ada

    Scenario: The user adds a folder by hand while Shore is running
      When the user makes a folder "bea" in Shore's characters folder
      Then Shore has a character "bea", without being started again

    Scenario Outline: A name that can't be used is refused
      Given Shore has a character "ada"
      When the user makes a character with <a name>
      Then Shore refuses and says why
      And ada is as it was

      Examples:
        | a name            |
        | the name "ada"    |
        | an empty name     |
        | the name ".ada"   |
        | the name "../ada" |

    Scenario: A picture for the character
      Given the user put "avatar.png" in ada's config folder
      When the web client lists the characters
      Then ada is shown with that picture

    Scenario Outline: Which picture is used
      Given ada's config folder holds <files>
      When the web client lists the characters
      Then ada is shown with <picture>

      Examples:
        | files                                  | picture               |
        | "avatar.webp" and "avatar.png"         | "avatar.png"          |
        | an empty "avatar.png" and "avatar.jpg" | "avatar.jpg"          |
        | "avatar.gif"                           | no picture of its own |

  Rule: A command goes to the character that was named, or else to the one chosen last

    Scenario: The user chooses a character
      Given Shore has the characters "ada" and "bea"
      When the user runs "shore character use bea"
      Then commands that name no character go to bea from then on

    Scenario: A command names its character
      Given the user has chosen the character "bea"
      When the user runs "shore --character ada msg send Hello"
      Then "Hello" is sent to ada
      And bea is still the character the user has chosen

    Scenario: There is only one character
      Given "ada" is the only character, and the user has chosen none
      When the user runs "shore msg send Hello"
      Then "Hello" is sent to ada

    Scenario: There are several and none was chosen
      Given Shore was just started with the characters "ada" and "bea"
      And the user has chosen none
      When the user runs "shore msg send Hello"
      Then the command fails, names both characters and says how to choose one

    Scenario: Another client has opened a character
      Given the user has chosen no character on the command line, and has opened bea in the web client
      When the user runs "shore msg send Hello"
      Then "Hello" is sent to bea

    Scenario: There are none
      Given Shore has no characters
      When the user runs "shore msg send Hello"
      Then the command fails and says how to make a character

    Scenario: A character that is not there
      When the user runs "shore character use cal"
      Then the command fails because there is no character "cal"
      And the user's choice stays as it was

    Scenario Outline: A command names a character that is not there
      Given the user has chosen the character "bea"
      When the user runs "<command>"
      Then the command fails because there is no character "cal"
      And nothing has changed for bea

      Examples:
        | command                                  |
        | shore --character cal msg delete last    |
        | shore --character cal model use large    |
        | SHORE_CHARACTER=cal shore msg send Hello |

    Scenario: The character that was chosen is not there any more
      Given the user has chosen the character "cal", and cal's folder has been removed since
      And the user has opened bea in the web client
      When the user runs "shore msg send Hello"
      Then "Hello" is sent to bea, as if the user had chosen none
      And the user is told that there is no character "cal", and that bea is used instead

  Rule: A character can have settings of its own

    Scenario: A setting for one character
      Given Shore has the characters "ada" and "bea"
      And the main config sets the chat model "small"
      And ada's own config sets the chat model "large", and nothing else
      When the user sends a message to ada and one to bea
      Then ada answers with "large" and bea with "small"
      And ada's other settings are those of the main config

    Scenario: A mistake in a character's config
      Given Shore is running
      When the user puts a setting that Shore does not know in ada's own config
      Then Shore keeps the settings it was using
      And it warns the user, naming ada, the file and the setting

    Scenario: Shore starts with a mistake in a character's config
      Given Shore has the characters "ada" and "bea"
      And ada's own config has a setting that Shore does not know
      When Shore starts
      Then bea can be used
      And ada can't, and whoever tries is told the file and the setting
      And ada's reminders wait

    Scenario: The mistake is corrected
      Given Shore was started with a mistake in ada's own config
      When the user corrects it
      Then ada can be used without a restart
      And its reminders that came due meanwhile go off

    Scenario: The user looks at a character
      Given Shore has a character "ada" with settings of its own
      When the user runs "shore character info"
      Then the command gives ada's config and data folders, and the workspace files that are in its prompt
      And it says that ada has settings of its own

  Rule: Deleting a character removes everything Shore keeps of it

    Scenario: The user deletes a character
      Given Shore has the characters "ada" and "bea"
      When the user runs "shore character delete ada" and types "ada" to confirm
      Then ada's workspace, config, threads, projects, reminders and usage are gone
      And nothing of bea has changed

    Scenario Outline: The user doesn't confirm
      When the user runs "shore character delete ada" and <doesn't confirm>
      Then nothing is deleted

      Examples:
        | doesn't confirm                       |
        | types something other than "ada"      |
        | runs it from a script without "--yes" |

    Scenario: The user keeps a copy
      When the user runs "shore character delete ada --export ada.shore.tar" and confirms
      Then an export of ada is saved as "ada.shore.tar" before anything is deleted

    Scenario: The copy can't be saved
      Given "ada.shore.tar" already exists
      When the user runs "shore character delete ada --export ada.shore.tar" and confirms
      Then the command fails and ada is not deleted

    Scenario: The deleted character was the one chosen
      Given the user has chosen the character "ada"
      When the user deletes ada
      Then the user has no character chosen any more

    Scenario: The deleted character is open in another window
      Given the user has ada open in two browser windows
      When the user deletes ada in one of them
      Then the other window has no character open any more
      And nothing that is sent from it goes to another character

  Rule: A character that runs its tools as its own user can prepare that account

    Scenario: The daemon starts
      Given ada's tools run as the user "ada-tools", whose home folder has a script ".init.sh"
      When the daemon starts
      Then the script is run once as that user, and what it prints goes to ".init.log" beside it

    Scenario: The daemon started with a mistake in the character's config
      Given ada's tools run as the user "ada-tools", whose home folder has a script ".init.sh"
      And the daemon was started with a mistake in ada's own config
      When the user corrects it
      Then the script is run then
