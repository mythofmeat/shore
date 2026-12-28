Feature: Antigravity (agy)
  The provider agy, called "Antigravity (agy)" in the web client, runs agy,
  Google's own program, which calls the model. The plan of a Google account pays
  for it instead of an API key. One agy serves every character and thread.

  Background:
    Given the character "ada"
    And ada's model is on agy

  Rule: Shore runs an agy of version 1.5.32 or later, and downloads one when there is none

    Scenario Outline: Which agy Shore runs
      Given SHORE_AGY_PATH is <named>, the PATH has <found>, and Shore has downloaded <kept>
      When Shore starts agy
      Then it runs <agy>

      Examples:
        | named        | found     | kept       | agy                                          |
        | /opt/agy/agy | agy 1.6.0 | agy 1.5.40 | the one that SHORE_AGY_PATH names            |
        | not set      | agy 1.6.0 | agy 1.5.40 | the one on the PATH                          |
        | not set      | agy 1.5.0 | agy 1.5.40 | the one that it downloaded                   |
        | not set      | no agy    | agy 1.5.40 | the one that it downloaded                   |
        | not set      | agy 1.5.0 | none       | the latest release, which it downloads first |

    Scenario Outline: A download of agy that can't be used is not kept
      Given Shore has to download agy, and the download <fault>
      When the user sends a message
      Then the reply fails, and the user is told why and that SHORE_AGY_PATH can name another copy
      And nothing of the download is kept

      Examples:
        | fault                        |
        | doesn't match its checksum   |
        | doesn't run as agy           |
        | is older than version 1.5.32 |

    Scenario: An agy that is too old is refused
      Given SHORE_AGY_PATH names an agy of version 1.5.0
      When the user sends a message
      Then the reply fails, and the user is told the oldest version that Shore works with

    Scenario Outline: Shore keeps only the agy that it downloaded up to date
      Given Shore runs <agy>, and a later version has come out
      When the daemon starts, or has run for another 24 hours
      Then <outcome>

      Examples:
        | agy                               | outcome                                                                 |
        | the agy that it downloaded        | it downloads the later version, and runs it the next time it starts agy |
        | the agy on the PATH               | it doesn't look for the later version                                   |
        | the agy that SHORE_AGY_PATH names | it doesn't look for the later version                                   |

  Rule: Shore's agy has a profile of its own and runs only while it is needed

    Scenario: agy runs with Shore's profile
      Given the user that the daemon runs as has an agy profile of their own
      When the user sends a message
      Then agy runs with the profile in the folder ".agy" of Shore's data folder, and not with theirs

    Scenario: agy is stopped when it has nothing to do
      Given agy has finished its last reply
      When 10 minutes pass without another
      Then Shore stops agy, and starts it again when it is next needed

  Rule: The character's system prompt takes the place of agy's own

    Scenario: What the model on agy is sent as its system prompt
      Given ada has the tools of an MCP server
      When the user sends a message
      Then the model is sent ada's system prompt, and not agy's own
      And after it the model is told how to call those tools

  Rule: An agy that goes silent, won't stop or ends by itself is started again when it is next needed

    Scenario: agy doesn't answer within 30 seconds
      Given Shore has asked agy to open a thread
      When agy hasn't answered after 30 seconds
      Then the reply fails, and the user is told where agy's log is
      And agy is stopped

    Scenario: agy says nothing for 10 minutes in the middle of a reply
      Given ada is writing a reply, and no tool is running
      When agy has sent nothing for 10 minutes
      Then agy is stopped, and the call that it was making is given up
      And agy's log up to then is kept, and the error says where

    Scenario Outline: Another reply on the same agy is not ended with it
      Given bob is writing a reply on agy too
      When <trouble>
      Then only ada's reply fails
      And agy is stopped once bob's reply is finished

      Examples:
        | trouble                                                                                       |
        | agy has sent nothing for ada's reply for 10 minutes                                           |
        | agy goes on with bob's reply, but hasn't opened ada's thread 30 seconds after it was asked to |

    Scenario: agy sends nothing for any reply
      Given bob is writing a reply on agy too
      When agy hasn't opened ada's thread 30 seconds after it was asked to, and has sent nothing for bob's reply since
      Then agy is stopped, and both replies fail

    Scenario: A long tool call is not taken for silence
      Given ada is running a command in a reply
      When agy sends nothing for 20 minutes because the command is still running
      Then the reply goes on, and agy isn't stopped

    Scenario: The user stops a reply while agy runs a command
      Given ada is running a command in a reply
      When the user stops the reply
      Then Shore tells agy to stop, and the command is shown as one that failed

    Scenario: agy doesn't stop when it is told to
      Given the user has stopped a reply of ada's
      When agy hasn't ended it after 10 seconds
      Then Shore stops agy itself

    Scenario: agy ends by itself while it runs a command
      Given ada is running a command in a reply
      When agy ends without having been told to
      Then the reply fails, and the command is shown as one that failed

  Rule: What agy says for itself is not taken for the character's words

    Scenario: agy's own warning comes instead of a reply
      When agy sends only a warning of its own, and reports no tokens used
      Then the reply fails with that warning, and it isn't shown as ada's words

    Scenario: The quota of agy runs out in the middle of a reply
      Given ada has run a command in a reply
      When agy warns that its quota is used up
      Then the reply fails with that warning, and it isn't shown as ada's words

    Scenario: agy tries a model call again by itself
      When a model call of agy's fails, and agy is going to make it again
      Then the user is told why it failed and how long agy waits

  Rule: Shore keeps a thread within what agy holds before it shortens the thread itself

    Scenario: agy reports how much context a model takes
      Given the user's config doesn't say how much context ada's model takes
      When agy reports during a reply that the model takes 1,000,000 tokens
      Then Shore takes the model's context to be 800,000 tokens, where agy would start to shorten the thread
