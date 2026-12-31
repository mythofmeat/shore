Feature: Managing logins
  A login is an account that the user has signed in to, for claude_agent or for
  agy. Each Claude login is a folder in `~/.claude-accounts`, in the home of the
  user that the daemon runs as, with a setup of Claude Code in it. agy's logins
  are kept in Shore's own data folder.

  Background:
    Given the character "ada"

  Rule: The folders in ~/.claude-accounts are the Claude logins

    Scenario Outline: What a Claude login is called
      Given "~/.claude-accounts" has the folder "login-1", <state>
      When the user runs "shore provider show claude_agent"
      Then the login is listed as <name>

      Examples:
        | state                                                          | name               |
        | which the config calls "work"                                  | "work"             |
        | signed in as garden@example.com, which the config doesn't name | garden@example.com |
        | not signed in, which the config doesn't name                   | "login-1"          |

    Scenario: There is no Claude login, only Claude Code's own sign-in
      Given there is no folder in "~/.claude-accounts", and the config names no login
      When the user runs "shore provider show claude_agent"
      Then only the login "subscription" is listed
      And it is the Claude Code sign-in of the user that the daemon runs as

    Scenario: None of the Claude logins is signed in
      Given "~/.claude-accounts" has only the folder "login-1", which isn't signed in
      When the user runs "shore provider show claude_agent"
      Then "login-1" is listed as signed out, and "subscription" beside it
      And calls are made with "subscription"

    Scenario: Two folders are signed in to the same Claude account
      Given "~/.claude-accounts" has the folders "a" and "b", both signed in as garden@example.com
      And the config names neither
      When the user runs "shore provider show claude_agent"
      Then one login is listed, garden@example.com, and calls are made with the folder "a"
      And the log says that both folders are signed in to that account

    Scenario: Two providers that run Claude Code share their logins
      Given the config has:
        """
        [providers.claude_agent]

        [providers.claude_work]
        sdk = "claude_agent"
        """
      When the user runs "shore provider auth add claude_work"
      Then the command fails and says that the logins are managed under claude_agent

    Scenario Outline: Only the name given to a Claude login is written to the config
      When the user adds a login of <provider> <named> and signs in to it
      Then the config <config>

      Examples:
        | provider     | named            | config                               |
        | claude_agent | called "private" | names "private" as one of its logins |
        | claude_agent | without a name   | stays as it was                      |
        | agy          | called "private" | stays as it was                      |
        | agy          | without a name   | stays as it was                      |

  Rule: A login can be renamed, and has nothing else to change

    Scenario Outline: The login in use is renamed
      Given <provider> uses the login "work"
      When the user runs "shore provider auth set <provider> work --name garden"
      Then the login is called "garden", and is still the one in use

      Examples:
        | provider     |
        | claude_agent |
        | agy          |

    Scenario Outline: What can be set for an API key can't be set for a login
      Given claude_agent and agy each have the logins "work" and "private"
      When the user runs "shore provider auth <arguments>"
      Then the command fails and says that <reason>

      Examples:
        | arguments                              | reason                                  |
        | order claude_agent private work        | the user chooses the login that is used |
        | set claude_agent work --disable        | a login can only be renamed             |
        | set claude_agent work --spend 20/month | Claude logins have no limits to set     |
        | set agy work --disable                 | a login can only be renamed             |
        | set agy work --spend 20/month          | agy has no API keys                     |

  Rule: Removing a login deletes its sign-in

    Scenario Outline: What is left of a login that is removed
      When the user removes the login "work" of <provider>
      Then the file with its sign-in is deleted
      And <the rest>

      Examples:
        | provider     | the rest                                                        |
        | claude_agent | the rest of its folder is kept in "~/.claude-accounts/.removed" |
        | agy          | nothing else of it is kept with agy's logins                    |

    Scenario Outline: A login that is being used isn't removed
      Given ada is writing a reply with the login "work" of <provider>
      When the user removes "work"
      Then Shore refuses because the login is in use
      And nothing changes

      Examples:
        | provider     |
        | claude_agent |
        | agy          |

  Rule: Shore can renew the Claude Code sign-in of the daemon's own user, but not rename or remove it

    Scenario: The login "subscription" is signed in again
      Given claude_agent has only the login "subscription"
      When the user runs "shore provider auth login claude_agent subscription" and signs in
      Then the Claude Code of the user that the daemon runs as is signed in with that account

    Scenario Outline: The user tries to change the login "subscription"
      Given claude_agent has only the login "subscription"
      When the user runs "shore provider auth <arguments>"
      Then the command fails and says that <reason>

      Examples:
        | arguments                                 | reason                                                     |
        | set claude_agent subscription --name work | this login can't be renamed                                |
        | remove claude_agent subscription --yes    | "claude auth logout" on the daemon's computer signs it out |
