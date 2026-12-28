Feature: The login a provider uses
  The provider claude_agent runs on Claude accounts, and agy on Google accounts.
  A login is an account that the user has signed in to. A provider can have
  several, and makes every call, for every character, with the one in use. The
  user chooses that one by hand.

  Background:
    Given the character "ada"

  Rule: Every call is made with the login that the user chose

    Background:
      Given claude_agent and agy each have the logins "work" and "private", and use "work"

    Scenario: Another Claude login takes over with the next reply
      Given ada is writing a reply on claude_agent
      When the user runs "shore provider auth use claude_agent private"
      Then ada finishes the reply with "work", tool calls and all
      And every reply that starts after that is made with "private"

    Scenario: Another agy login takes over once no reply is being written
      Given ada and another character, "bea", are each writing a reply on agy
      When the user runs "shore provider auth use agy private"
      Then the user is told that agy switches when the two replies have finished
      And both are finished with "work", and the next reply after them is made with "private"

    Scenario: The user takes back a switch that agy hasn't made yet
      Given agy is waiting for a reply to finish before it switches to "private"
      When the user runs "shore provider auth use agy work"
      Then agy goes on using "work" after that reply

    Scenario Outline: The chosen login outlasts a restart
      Given <state>
      When the daemon restarts
      Then <provider> uses "private"

      Examples:
        | provider     | state                                                                |
        | claude_agent | the user has chosen "private" for claude_agent                       |
        | agy          | the user has chosen "private" for agy                                |
        | agy          | agy is waiting for a reply to finish before it switches to "private" |

    Scenario Outline: A login is chosen by its name or its email address
      Given "private" is signed in as garden@example.com, and no reply is being written
      When the user runs "shore provider auth use <provider> <login>"
      Then <provider> uses "private"

      Examples:
        | provider     | login              |
        | claude_agent | private            |
        | claude_agent | garden@example.com |
        | agy          | private            |
        | agy          | garden@example.com |

    Scenario Outline: A login that can't be used isn't chosen
      Given "private" is signed out
      When the user runs "shore provider auth use <provider> <login>"
      Then Shore refuses because <reason>
      And <provider> still uses "work"

      Examples:
        | provider     | login   | reason                                 |
        | claude_agent | private | "private" has to be signed in first    |
        | claude_agent | roof    | there is no login "roof"               |
        | claude_agent | --auto  | the user has to choose a login by name |
        | agy          | private | "private" has to be signed in first    |
        | agy          | roof    | there is no login "roof"               |
        | agy          | --auto  | the user has to choose a login by name |

  Rule: A login that reaches its limit or is turned away stays in use

    Background:
      Given claude_agent and agy each have the logins "work" and "private", and use "work"

    Scenario Outline: No other login takes over when a reply is turned down
      When a reply on <provider> is turned down because <reason>
      Then the reply fails, and the user is told why
      And the next message is sent with "work" as well

      Examples:
        | provider     | reason                                   |
        | claude_agent | "work" has reached its usage limit       |
        | claude_agent | Claude wants a payment for "work"        |
        | claude_agent | the sign-in of "work" is no longer valid |
        | agy          | the quota of "work" is used up           |

    Scenario: A Claude login reaches its limit partway through a reply
      Given ada has run a command in a reply on claude_agent
      When Claude turns down the rest of the reply because "work" has reached its usage limit
      Then the reply fails there
      And neither the reply nor the command is started again with "private"

    Scenario: A Claude login that is no longer valid is listed as signed out
      When Claude turns down a reply because the sign-in of "work" is no longer valid
      Then "work" is listed as signed out, with the command that signs it in again
      And it is still listed as the login in use

  Rule: A reply for which nobody is signed in fails before the model is called

    Scenario Outline: The provider has no login that can make the call
      Given <state>
      When the user sends a message to ada, whose model is on <provider>
      Then the reply fails, and the model isn't called
      And the user is told to run "<command>"

      Examples:
        | provider     | state                                                                  | command                                     |
        | claude_agent | claude_agent uses "work" from the config, but the folder of it is gone | shore provider auth login claude_agent work |
        | agy          | nobody is signed in to agy                                             | shore provider auth login agy               |

  Rule: Shore changes the login by itself only when the one in use can't be found or is signed out, or when the first is added

    Scenario Outline: The login in use is removed
      Given <provider> uses "work", and also has "old", <state>, and "private"
      When the user removes "work"
      Then <provider> uses "private"

      Examples:
        | provider     | state                              |
        | claude_agent | which is signed out                |
        | agy          | whose sign-in is gone              |
        | agy          | which Google wants signed in again |

    Scenario Outline: The login in use is removed and no other is signed in
      Given <provider> uses "work", and <others>
      When the user removes "work"
      Then <outcome>

      Examples:
        | provider     | others                                                         | outcome                                                            |
        | claude_agent | has no other login                                             | claude_agent uses the Claude Code sign-in of the daemon's own user |
        | claude_agent | the folder of its only other login, "old", has no sign-in      | claude_agent uses the Claude Code sign-in of the daemon's own user |
        | claude_agent | the sign-in of its only other login, "old", is no longer valid | claude_agent uses "old"                                            |
        | agy          | has no other login                                             | nobody is signed in to agy                                         |
        | agy          | the sign-in of its only other login, "old", is gone            | nobody is signed in to agy                                         |
        | agy          | the sign-in of its only other login, "old", is no longer valid | agy uses "old"                                                     |

    Scenario Outline: Another login is signed in while the one in use is signed out
      Given <provider> uses "work", which is signed out
      When the user adds the login "private" and signs in to it
      Then <provider> uses "private"

      Examples:
        | provider     |
        | claude_agent |
        | agy          |

    Scenario Outline: The first login is used as soon as it is added
      Given <provider> has no login of its own, and <state>
      When the user adds the login "private" and signs in to it
      Then <provider> uses "private"

      Examples:
        | provider     | state                                                 |
        | claude_agent | uses the Claude Code sign-in of the daemon's own user |
        | agy          | nobody is signed in to it                             |

    Scenario: The folder of the Claude login in use is deleted by hand
      Given claude_agent uses the login "garden@example.com", which the config doesn't name
      And it also has the logins "private" and "roof"
      When the user deletes the folder of "garden@example.com"
      Then calls made more than 30 seconds later use "private", the first of the others by name

    Scenario: The folder of the Claude login that the user chose is found again
      Given claude_agent uses "private" because the folder of "work", which the user chose, can't be found
      When the folder is back, and the daemon restarts
      Then claude_agent uses "work"

    Scenario Outline: The name of the Claude login in use changes outside Shore
      Given claude_agent uses the login garden@example.com, which the config doesn't name, and also has "alder"
      When the user <change>, whether the daemon is running or not
      Then calls are still made with the same folder, and its login is listed as <name>

      Examples:
        | change                                                                     | name             |
        | calls the login "work" in the config                                       | "work"           |
        | signs its folder in as roof@example.com with Claude Code itself, not Shore | roof@example.com |

    Scenario: A Claude login is added that comes before the one in use by name
      Given claude_agent uses "work", its first login, which nobody had to choose
      When the user adds the login "garden", and the daemon restarts
      Then claude_agent still uses "work"
