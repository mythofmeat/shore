Feature: Devices, config, transfers and diagnostics in the settings
  Four pages of the settings are for running Shore: Devices has everything that
  is signed in, Configuration has what the config says, Export & import moves a
  character to another Shore, and Diagnostics has what Shore is doing. The user
  is signed in to the web client and has the settings open.

  Rule: The page Devices shows everything that is signed in, and can sign it out

    Scenario: What is signed in to Shore
      Given the user is signed in from two browsers, the desktop app and the command line
      And the user has made an automation key
      When the user opens the settings page Devices
      Then each of the five is listed with what it is and when it was last used
      And the browser that the user is in is marked as the current one

    Scenario: Another browser is signed out
      Given the user is signed in from two browsers
      When the user signs out the other one on the settings page Devices
      Then the web client in that browser shows the sign-in page at once
      And that browser is no longer listed

    Scenario: The browser the user is in is signed out
      When the user signs out the current browser on the settings page Devices
      Then the user is asked whether to go on, and told what it takes to sign in again

    Scenario: The password is changed
      When the user changes the password on the settings page Devices
      Then the user has to give the current one, and the new one twice
      And whatever is signed in stays signed in

  Rule: A signed-in user can let another browser or a script in

    Scenario: A sign-in code for a phone
      When the user makes a sign-in code on the settings page Devices
      Then it is shown as a link and as a QR code that the phone can scan
      And the page counts down the 5 minutes that it is valid

    Scenario: An address that the phone can't reach
      When the user enters "localhost:7340" as the address for the other device
      Then the user is told that only this machine can reach that address

    Scenario: A key for a script
      When the user makes an automation key that may only stop and resume Shore
      Then the key is shown once, with an example of a request that uses it

  Rule: The page Configuration shows what each setting is and changes it

    Scenario: What is said of a setting
      When the user opens the settings page Configuration
      Then each setting has its key, what it does and its value
      And its default is given as well where the value differs from it
      And a secret only says whether it is set

    Scenario Outline: A setting is saved
      When the user saves a setting that <kind>
      Then the user is told that it is saved, and that <note>

      Examples:
        | kind                                 | note                                 |
        | the daemon only reads when it starts | the daemon has to be restarted first |
        | is overridden by a preference        | the preference counts instead        |

    Scenario: Files that were changed by hand are read again
      Given the user has changed "config.toml" and a prompt file in an editor
      When the user chooses Reload from disk on the settings page Configuration
      Then the user is told which prompt files changed and which settings need a restart
      And nothing is applied until the user chooses Apply and refresh prompts

  Rule: The page Export & import moves a character through the browser

    Scenario: A character is exported
      When the user creates an export of "ada" on the settings page Export & import
      Then the page shows that it is being made, and offers the download when it is ready
      And it says when the export will be gone

    Scenario: A download that broke off
      Given the export of "ada" is ready
      When only part of it arrives in the browser
      Then no file is saved
      And the user is told that the download is incomplete

    Scenario: An archive is uploaded and imported
      Given the user has uploaded an archive of the character "bea"
      When the user chooses Import beside it
      Then the user is told before it starts that the characters Shore has are kept

    Scenario: An archive that is too large to upload
      When the user picks an archive that is larger than the page allows
      Then it is not uploaded, and the user is told what the limit is

  Rule: The page Diagnostics says what Shore is doing and what went wrong lately

    Scenario: What ada is doing now
      Given ada is writing a reply in "Garden"
      And ada has a reminder for tomorrow
      When the user opens the settings page Diagnostics
      Then it says that ada is replying in "Garden", and for how long already
      And it says when the reminder is due

    Scenario: The latest model calls
      When the user opens the settings page Diagnostics
      Then it has the last 10 model calls, each with its model, how long it took and how it ended
      And it has the last times that another key had to be used

    Scenario: What this browser asked for
      Given the user has sent a message and renamed a thread in this browser
      When the user opens the settings page Diagnostics
      Then both are listed with what became of them
      And the user can put away those that are over

    Scenario: Diagnostics names an MCP server that can't be reached
      Given an MCP server from the config can't be reached
      When the user opens the settings page Diagnostics
      Then it says which server that is, why, and when Shore tries it again
