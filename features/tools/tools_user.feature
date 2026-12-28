Feature: The system user a character's tools run as
  A character's commands and file reads happen on the daemon's machine, as the
  user the daemon runs as. The config can give the character a system user of
  its own instead, which keeps it out of the daemon's files and of the other
  characters'. The daemon needs the right to switch users for that.

  Background:
    Given the character "ada"
    And ada has the tools bash and read

  Rule: Without a user of its own, a character's tools run as the daemon's user

    Scenario: A command runs as the daemon's user, without its special rights
      Given the config names no user for ada's tools
      When ada runs "id -un"
      Then the result is the user that the daemon runs as
      And the command has none of the Linux capabilities the daemon was given

    Scenario: A command gets little of the daemon's environment
      Given the config names no user for ada's tools
      And the daemon's environment has a secret "API_KEY" and a setting "GARDEN_ZONE"
      And ada's config has pass_env = ["GARDEN_ZONE"] under [tools]
      When ada runs "env"
      Then the result has GARDEN_ZONE, and the daemon's PATH, HOME and USER
      And the result doesn't have API_KEY

  Rule: With a user of its own, a character can do what that user may do and no more

    Background:
      Given ada's config has:
        """
        [tools]
        user = "garden"
        """
      And the daemon may switch to the user "garden"

    Scenario: Commands run as that user, with no way to gain rights
      When ada runs "id -un"
      Then the result is "garden"
      And the command has no Linux capabilities and can't gain any, even through sudo

    Scenario: Files are read with that user's permissions
      Given a file that only the daemon's user can read
      When ada reads the file
      Then Shore refuses because the file can't be read

    Scenario: Commands can't touch what belongs to the daemon
      When ada runs a command that opens the daemon's data or stops the daemon's process
      Then the command fails because it isn't permitted

    Scenario: A character can't reach another character's workspace
      Given bea's tools run as another user, and bea's workspace is closed to "garden"
      When ada lists bea's workspace in a command
      Then the command fails because permission is denied

    Scenario: The daemon's environment stays with the daemon
      Given the daemon's environment has a secret "API_KEY" and a setting "GARDEN_ZONE"
      And ada's config has pass_env = ["GARDEN_ZONE"] under [tools]
      When ada runs "env"
      Then the result has GARDEN_ZONE, and the home and name of the user "garden"
      And the result doesn't have API_KEY

    Scenario: Shore's own git commands in the workspace run as that user too
      Given ada's repository has a filter that runs a program on every file it commits
      When Shore commits what ada left uncommitted
      Then the filter's program runs as "garden"

    Scenario: Gaining rights can be allowed
      Given ada's config has no_new_privs = false under [tools]
      And the daemon isn't kept from gaining rights itself
      When ada runs a program that gains rights by its own permissions, such as sudo
      Then the program can gain them

  Rule: Tools that can't run as the character's user don't run at all

    Scenario Outline: A user that can't be used stops the character's tools
      Given the user named for ada's tools is <user>
      When ada runs a command
      Then Shore refuses because <reason>
      And nothing runs as the daemon's user instead

      Examples:
        | user                                    | reason                                     |
        | "gardener", which the system hasn't got | there is no user by that name              |
        | "4242", a uid that belongs to no user   | such a uid needs its group too             |
        | "garden", which the daemon can't become | the daemon lacks the right to switch users |

  Rule: The daemon's log warns of what a character's user can't do

    Scenario: Pictures and chat logs are out of the user's reach
      Given ada's tools run as a user that can't reach ada's pictures and chat logs
      When the daemon starts
      Then the daemon's log warns that ada can't open them

    Scenario: The daemon can't stop the user's commands
      Given the daemon may switch to the user of ada's tools, but not stop that user's processes
      When ada runs a command for the first time
      Then the daemon's log warns that time limits and stopping a reply can't stop ada's commands
